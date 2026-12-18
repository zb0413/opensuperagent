import type { RawMcpTool } from "./tool-bridge.js";

/** Protocol version for the stateless (no-initialize) MCP HTTP transport. */
export const MCP_STATELESS_PROTOCOL_VERSION = "2026-07-28";

const ENVELOPE_PROTOCOL_VERSION = "io.modelcontextprotocol/protocolVersion";
const ENVELOPE_CLIENT_INFO = "io.modelcontextprotocol/clientInfo";
const ENVELOPE_CLIENT_CAPABILITIES =
  "io.modelcontextprotocol/clientCapabilities";

const UNSUPPORTED_PROTOCOL_VERSION = -32022;
const MAX_LIST_PAGES = 100;

export interface StatelessHttpClientOptions {
  headers?: Record<string, string>;
  clientInfo?: { name: string; version: string };
  clientCapabilities?: Record<string, unknown>;
  /** Protocol version to request first; defaults to MCP_STATELESS_PROTOCOL_VERSION. */
  protocolVersion?: string;
  fetch?: typeof fetch;
}

export interface StatelessToolCallResult {
  content?: unknown;
  structuredContent?: unknown;
  isError?: boolean;
  [key: string]: unknown;
}

export class McpHttpError extends Error {
  readonly code?: number;
  readonly data?: unknown;
  readonly httpStatus?: number;

  constructor(
    message: string,
    options: { code?: number; data?: unknown; httpStatus?: number } = {},
  ) {
    super(message);
    this.name = "McpHttpError";
    this.code = options.code;
    this.data = options.data;
    this.httpStatus = options.httpStatus;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function mediaTypeEssence(contentType: string | null): string {
  return (contentType ?? "").split(";")[0]!.trim().toLowerCase();
}

function parseSsePayloads(text: string): unknown[] {
  const payloads: unknown[] = [];
  const events = text.replace(/\r\n/g, "\n").split("\n\n");
  for (const event of events) {
    const dataLines: string[] = [];
    for (const line of event.split("\n")) {
      if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).replace(/^ /, ""));
      }
    }
    if (!dataLines.length) continue;
    const data = dataLines.join("\n").trim();
    if (!data) continue;
    try {
      payloads.push(JSON.parse(data));
    } catch {
      // Ignore malformed SSE events; a valid response for this request must
      // still arrive to resolve the call.
    }
  }
  return payloads;
}

function pickNegotiatedVersion(
  data: unknown,
  current: string,
): string | undefined {
  if (!isRecord(data) || !Array.isArray(data.supported)) return undefined;
  const supported = data.supported.filter(
    (value): value is string => typeof value === "string" && value.length > 0,
  );
  const next = supported.find((version) => version !== current);
  return next;
}

/**
 * Minimal MCP client for the stateless Streamable HTTP protocol (2026-07-28).
 *
 * Each request is a self-contained HTTP POST carrying the protocol version and
 * client capabilities in `params._meta` plus matching routing headers
 * (`mcp-protocol-version`, `mcp-method`, and `mcp-name` where applicable).
 * There is no initialize handshake or session to maintain.
 */
export class StatelessHttpMcpClient {
  private protocolVersion: string;
  private readonly url: URL;
  private readonly userHeaders: Record<string, string>;
  private readonly clientInfo: { name: string; version: string };
  private readonly clientCapabilities: Record<string, unknown>;
  private readonly fetchImpl: typeof fetch;
  private nextId = 1;

  constructor(url: URL, options: StatelessHttpClientOptions = {}) {
    this.url = url;
    this.protocolVersion =
      options.protocolVersion ?? MCP_STATELESS_PROTOCOL_VERSION;
    this.userHeaders = options.headers ?? {};
    this.clientInfo = options.clientInfo ?? {
      name: "opensuperagent",
      version: "0.1.1",
    };
    this.clientCapabilities = options.clientCapabilities ?? {};
    this.fetchImpl = options.fetch ?? fetch;
  }

  async listTools(): Promise<{ tools: RawMcpTool[] }> {
    const tools: RawMcpTool[] = [];
    const seenCursors = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < MAX_LIST_PAGES; page += 1) {
      const params: Record<string, unknown> = cursor ? { cursor } : {};
      const result = await this.request("tools/list", params);
      const pageTools = Array.isArray(result.tools) ? result.tools : [];
      for (const tool of pageTools) {
        if (isRecord(tool) && typeof tool.name === "string" && tool.name) {
          tools.push({
            name: tool.name,
            ...(typeof tool.description === "string"
              ? { description: tool.description }
              : {}),
            ...(isRecord(tool.inputSchema)
              ? { inputSchema: tool.inputSchema }
              : {}),
          });
        }
      }
      const nextCursor =
        typeof result.nextCursor === "string" && result.nextCursor
          ? result.nextCursor
          : undefined;
      if (!nextCursor || seenCursors.has(nextCursor)) break;
      seenCursors.add(nextCursor);
      cursor = nextCursor;
    }
    return { tools };
  }

  async callTool(params: {
    name: string;
    arguments?: Record<string, unknown>;
  }): Promise<StatelessToolCallResult> {
    const result = await this.request("tools/call", {
      name: params.name,
      arguments: params.arguments ?? {},
    });
    return result as StatelessToolCallResult;
  }

  async close(): Promise<void> {
    // Stateless: nothing to tear down.
  }

  private async request(
    method: string,
    params: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    return this.requestWithNegotiation(method, params, true);
  }

  private async requestWithNegotiation(
    method: string,
    params: Record<string, unknown>,
    allowNegotiation: boolean,
  ): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    const existingMeta = isRecord(params._meta) ? params._meta : {};
    const envelope = {
      ...existingMeta,
      [ENVELOPE_PROTOCOL_VERSION]: this.protocolVersion,
      [ENVELOPE_CLIENT_INFO]: this.clientInfo,
      [ENVELOPE_CLIENT_CAPABILITIES]: this.clientCapabilities,
    };
    const body = {
      jsonrpc: "2.0",
      id,
      method,
      params: { ...params, _meta: envelope },
    };
    const headers = this.buildHeaders(method, params);

    let response: Response;
    try {
      response = await this.fetchImpl(this.url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      });
    } catch (error) {
      throw new McpHttpError(
        `Streamable HTTP error: Error POSTing to endpoint: ${errorMessage(error)}`,
      );
    }

    const payload = await this.readResponse(response, id);
    if (isRecord(payload.error)) {
      const error = payload.error;
      const code = typeof error.code === "number" ? error.code : undefined;
      const message =
        typeof error.message === "string"
          ? error.message
          : "Unknown MCP error";
      if (
        allowNegotiation &&
        code === UNSUPPORTED_PROTOCOL_VERSION &&
        error.data !== undefined
      ) {
        const next = pickNegotiatedVersion(error.data, this.protocolVersion);
        if (next) {
          this.protocolVersion = next;
          return this.requestWithNegotiation(method, params, false);
        }
      }
      throw new McpHttpError(
        code !== undefined ? `MCP error ${code}: ${message}` : message,
        { code, data: error.data, httpStatus: response.status },
      );
    }
    if (!isRecord(payload.result)) {
      throw new McpHttpError(
        `Streamable HTTP error: Invalid MCP response for ${method}`,
        { httpStatus: response.status },
      );
    }
    const result = payload.result;
    if (typeof result.resultType === "string" && result.resultType !== "complete") {
      if (result.resultType === "input_required") {
        throw new McpHttpError(
          `MCP request ${method} requires additional client input (input_required), which is not supported`,
          { httpStatus: response.status },
        );
      }
      throw new McpHttpError(
        `MCP request ${method} returned unsupported resultType: ${result.resultType}`,
        { httpStatus: response.status },
      );
    }
    return result;
  }

  private buildHeaders(
    method: string,
    params: Record<string, unknown>,
  ): Headers {
    const headers = new Headers();
    for (const [key, value] of Object.entries(this.userHeaders)) {
      headers.set(key, value);
    }
    headers.set("content-type", "application/json");
    headers.set("accept", "application/json, text/event-stream");
    headers.set("mcp-protocol-version", this.protocolVersion);
    headers.set("mcp-method", method);
    const mirrorName =
      method === "tools/call" || method === "prompts/get"
        ? params.name
        : method === "resources/read"
          ? params.uri
          : undefined;
    if (typeof mirrorName === "string" && mirrorName) {
      headers.set("mcp-name", mirrorName);
    } else {
      headers.delete("mcp-name");
    }
    return headers;
  }

  private async readResponse(
    response: Response,
    requestId: number,
  ): Promise<Record<string, unknown>> {
    const mediaType = mediaTypeEssence(response.headers.get("content-type"));
    if (mediaType === "text/event-stream") {
      const text = await response.text();
      const payloads = parseSsePayloads(text);
      const match = payloads.find(
        (payload) =>
          isRecord(payload) &&
          payload.id === requestId &&
          (isRecord(payload.result) || isRecord(payload.error)),
      );
      if (match) return match as Record<string, unknown>;
      throw new McpHttpError(
        `Streamable HTTP error: SSE stream ended without a response for request ${requestId}`,
        { httpStatus: response.status },
      );
    }

    const text = await response.text();
    if (!text.trim()) {
      throw new McpHttpError(
        `Streamable HTTP error: HTTP ${response.status} ${response.statusText}`.trim(),
        { httpStatus: response.status },
      );
    }

    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      if (!response.ok) {
        const snippet = text.trim().slice(0, 300);
        throw new McpHttpError(
          `Streamable HTTP error: HTTP ${response.status} ${response.statusText}: ${snippet}`,
          { httpStatus: response.status },
        );
      }
      throw new McpHttpError(
        `Streamable HTTP error: Invalid JSON from MCP endpoint`,
        { httpStatus: response.status },
      );
    }

    if (!isRecord(payload)) {
      throw new McpHttpError(
        `Streamable HTTP error: Invalid JSON-RPC response`,
        { httpStatus: response.status },
      );
    }
    if (payload.error === undefined && payload.result === undefined) {
      throw new McpHttpError(
        `Streamable HTTP error: HTTP ${response.status} ${response.statusText}`.trim(),
        { httpStatus: response.status },
      );
    }
    return payload;
  }
}
