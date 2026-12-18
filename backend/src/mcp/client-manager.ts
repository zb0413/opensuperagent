import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { McpServerSpec, McpTransport, WorkerDefinitionSpec } from "../types.js";
import {
  buildMcpToolDescriptors,
  parseMcpToolName,
  type McpToolDescriptor,
  type RawMcpTool,
} from "./tool-bridge.js";
import { StatelessHttpMcpClient } from "./stateless-http-client.js";
import { logger } from "../logging/index.js";

/** Minimal surface shared by legacy SDK clients and the stateless HTTP client. */
export interface McpToolClient {
  listTools(): Promise<{ tools: RawMcpTool[] }>;
  callTool(params: {
    name: string;
    arguments?: Record<string, unknown>;
  }): Promise<McpToolCallResult>;
  close(): Promise<void>;
}

export interface McpToolCallResult {
  content?: unknown;
  structuredContent?: unknown;
  isError?: boolean;
  [key: string]: unknown;
}

export interface McpLogger {
  warn(message: string): void;
  error(message: string): void;
}

const defaultLogger: McpLogger = {
  warn: (message) => logger.warn(message),
  error: (message) => logger.error(message),
};

type McpSdk = {
  Client: typeof import("@modelcontextprotocol/sdk/client/index.js").Client;
  StdioClientTransport: typeof import("@modelcontextprotocol/sdk/client/stdio.js").StdioClientTransport;
  StreamableHTTPClientTransport: typeof import("@modelcontextprotocol/sdk/client/streamableHttp.js").StreamableHTTPClientTransport;
  SSEClientTransport: typeof import("@modelcontextprotocol/sdk/client/sse.js").SSEClientTransport;
};

let sdkPromise: Promise<McpSdk> | undefined;
function loadSdk(): Promise<McpSdk> {
  return (sdkPromise ??= Promise.all([
    import("@modelcontextprotocol/sdk/client/index.js"),
    import("@modelcontextprotocol/sdk/client/stdio.js"),
    import("@modelcontextprotocol/sdk/client/streamableHttp.js"),
    import("@modelcontextprotocol/sdk/client/sse.js"),
  ]).then(([client, stdio, http, sse]) => ({
    Client: client.Client,
    StdioClientTransport: stdio.StdioClientTransport,
    StreamableHTTPClientTransport: http.StreamableHTTPClientTransport,
    SSEClientTransport: sse.SSEClientTransport,
  })));
}

export type McpConnectionStatus = "pending" | "connected" | "failed" | "disabled";

/** Safe, secret-free transport details for the console. */
export type McpTransportView =
  | {
      type: "stdio";
      command: string;
      args?: string[];
      cwd?: string;
      hasEnv: boolean;
    }
  | {
      type: "http" | "sse";
      url: string;
      hasHeaders: boolean;
    };

export interface McpServerView {
  name: string;
  description?: string;
  enabled: boolean;
  status: McpConnectionStatus;
  transport: McpTransportView;
  tools: McpToolDescriptor[];
  error?: string;
}

interface Connection {
  spec: McpServerSpec;
  client?: McpToolClient;
  tools: McpToolDescriptor[];
  status: "connected" | "failed";
  error?: string;
}

function redactUrl(raw: string): string {
  try {
    const url = new URL(raw);
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch {
    return "<invalid url>";
  }
}

function transportView(transport: McpTransport): McpTransportView {
  if (transport.type === "stdio") {
    return {
      type: "stdio",
      command: transport.command,
      ...(transport.args ? { args: transport.args } : {}),
      ...(transport.cwd ? { cwd: transport.cwd } : {}),
      hasEnv: !!transport.env && Object.keys(transport.env).length > 0,
    };
  }
  return {
    type: transport.type,
    url: redactUrl(transport.url),
    hasHeaders: !!transport.headers && Object.keys(transport.headers).length > 0,
  };
}

function createTransport(sdk: McpSdk, spec: McpServerSpec): Transport {
  const transport = spec.transport;
  if (transport.type === "stdio") {
    return new sdk.StdioClientTransport({
      command: transport.command,
      args: transport.args,
      cwd: transport.cwd,
      env: transport.env,
    });
  }
  const url = new URL(transport.url);
  const requestInit = transport.headers ? { headers: transport.headers } : undefined;
  return transport.type === "http"
    ? new sdk.StreamableHTTPClientTransport(url, { requestInit })
    : new sdk.SSEClientTransport(url, { requestInit });
}

function resultText(result: unknown): string {
  const payload = result as { content?: unknown; structuredContent?: unknown };
  if (Array.isArray(payload.content)) {
    const parts = payload.content
      .filter(
        (item): item is { type: string; text: string } =>
          !!item &&
          typeof item === "object" &&
          (item as { type?: unknown }).type === "text" &&
          typeof (item as { text?: unknown }).text === "string",
      )
      .map((item) => item.text);
    if (parts.length) return parts.join("\n");
  }
  if (payload.structuredContent !== undefined)
    return JSON.stringify(payload.structuredContent);
  return "";
}

/**
 * Owns shared MCP connections. Clients live on the host process so stdio
 * subprocesses and SSE streams stay alive across worker sessions; failures are
 * isolated per server and never prevent native tools from running.
 */
export class McpClientManager {
  private readonly connections = new Map<string, Connection>();
  private initPromise: Promise<void> | undefined;

  constructor(
    private readonly servers: readonly McpServerSpec[],
    private readonly logger: McpLogger = defaultLogger,
  ) {}

  /** Idempotent: connect and discover tools for every enabled server once. */
  initialize(): Promise<void> {
    return (this.initPromise ??= this.connectAll());
  }

  private async connectAll(): Promise<void> {
    const active = this.servers.filter((server) => server.enabled);
    await Promise.all(
      active.map(async (spec) => {
        try {
          this.connections.set(spec.name, await this.connect(spec));
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          this.logger.warn(`[mcp] server ${spec.name} unavailable: ${message}`);
          this.connections.set(spec.name, {
            spec,
            tools: [],
            status: "failed",
            error: message,
          });
        }
      }),
    );
  }

  private async connect(spec: McpServerSpec): Promise<Connection> {
    if (spec.transport.type !== "http") {
      return this.connectLegacy(spec);
    }
    // HTTP endpoints may speak either the legacy handshake protocol or the
    // stateless 2026-07-28 protocol; fall back to the stateless client when
    // the SDK's initialize flow is rejected.
    try {
      return await this.connectLegacy(spec);
    } catch (legacyError) {
      try {
        return await this.connectStateless(spec);
      } catch {
        throw legacyError;
      }
    }
  }

  private async connectLegacy(spec: McpServerSpec): Promise<Connection> {
    const sdk = await loadSdk();
    const client = new sdk.Client(
      { name: "opensuperagent", version: "0.1.1" },
      { capabilities: {} },
    );
    const toolClient: McpToolClient = {
      listTools: async () => {
        const listed = await client.listTools();
        return { tools: listed.tools ?? [] };
      },
      callTool: (params) => client.callTool(params),
      close: () => client.close(),
    };
    await client.connect(createTransport(sdk, spec));
    try {
      const listed = await toolClient.listTools();
      return {
        spec,
        client: toolClient,
        tools: buildMcpToolDescriptors(spec.name, listed.tools ?? []),
        status: "connected",
      };
    } catch (error) {
      await client.close().catch(() => undefined);
      throw error;
    }
  }

  private async connectStateless(spec: McpServerSpec): Promise<Connection> {
    if (spec.transport.type !== "http") {
      throw new Error("Stateless MCP transport is only supported for HTTP");
    }
    const client = new StatelessHttpMcpClient(new URL(spec.transport.url), {
      headers: spec.transport.headers,
      clientInfo: { name: "opensuperagent", version: "0.1.1" },
    });
    try {
      const listed = await client.listTools();
      return {
        spec,
        client,
        tools: buildMcpToolDescriptors(spec.name, listed.tools ?? []),
        status: "connected",
      };
    } catch (error) {
      await client.close().catch(() => undefined);
      throw error;
    }
  }

  /** Names of enabled servers, used to validate worker references. */
  registeredNames(): ReadonlySet<string> {
    return new Set(this.servers.filter((server) => server.enabled).map((s) => s.name));
  }

  /** Tools authorized by a worker definition, with per-server allowlists. */
  toolsFor(definition: WorkerDefinitionSpec | undefined): McpToolDescriptor[] {
    if (!definition?.mcpServers?.length) return [];
    const allowlist = definition.mcpTools ?? {};
    const tools: McpToolDescriptor[] = [];
    for (const name of definition.mcpServers) {
      const connection = this.connections.get(name);
      if (!connection || connection.status !== "connected") continue;
      const allowed = allowlist[name];
      tools.push(
        ...connection.tools.filter(
          (tool) => !allowed || allowed.includes(tool.name),
        ),
      );
    }
    return tools;
  }

  async callTool(
    exposedName: string,
    args: Record<string, unknown>,
  ): Promise<string> {
    await this.initialize();
    const parsed = parseMcpToolName(exposedName);
    if (!parsed)
      throw new Error(`${exposedName} is not an MCP tool`);
    const connection = this.connections.get(parsed.server);
    if (!connection?.client || connection.status !== "connected")
      throw new Error(`MCP server ${parsed.server} is unavailable`);
    const tool = connection.tools.find((item) => item.exposedName === exposedName);
    if (!tool) throw new Error(`MCP tool ${exposedName} is not available`);
    const result = await connection.client.callTool({
      name: tool.name,
      arguments: args,
    });
    const text = resultText(result);
    if (result.isError)
      throw new Error(
        `MCP tool ${exposedName} failed: ${text || "unknown error"}`,
      );
    return text;
  }

  listServers(): McpServerView[] {
    return this.servers.map((spec) => {
      const connection = this.connections.get(spec.name);
      return {
        name: spec.name,
        ...(spec.description ? { description: spec.description } : {}),
        enabled: spec.enabled,
        status: !spec.enabled
          ? "disabled"
          : (connection?.status ?? "pending"),
        transport: transportView(spec.transport),
        tools: connection?.tools ?? [],
        ...(connection?.error ? { error: connection.error } : {}),
      };
    });
  }

  async close(): Promise<void> {
    const clients = [...this.connections.values()]
      .map((connection) => connection.client)
      .filter((client): client is McpToolClient => !!client);
    this.connections.clear();
    await Promise.allSettled(clients.map((client) => client.close()));
  }
}
