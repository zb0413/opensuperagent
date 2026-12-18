import { it } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { McpClientManager } from "../src/mcp/client-manager.js";
import {
  MCP_STATELESS_PROTOCOL_VERSION,
  StatelessHttpMcpClient,
} from "../src/mcp/stateless-http-client.js";

const silent = { warn: () => {}, error: () => {} };

function resultText(result: unknown): string {
  const payload = result as { content?: Array<{ text?: string }> };
  return payload.content?.[0]?.text ?? "";
}

interface RecordedPost {
  headers: IncomingHttpHeaders;
  body: Record<string, unknown>;
}

type JsonRpcBody = {
  jsonrpc?: string;
  id?: unknown;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: unknown;
};

function sendJson(
  res: ServerResponse,
  status: number,
  payload: JsonRpcBody | Record<string, unknown>,
): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(payload));
}

function sendRpcError(
  res: ServerResponse,
  status: number,
  id: unknown,
  code: number,
  message: string,
  data?: unknown,
): void {
  sendJson(res, status, {
    jsonrpc: "2.0",
    id,
    error: { code, message, ...(data !== undefined ? { data } : {}) },
  });
}

async function readJsonBody(req: IncomingMessage): Promise<JsonRpcBody> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? (JSON.parse(text) as JsonRpcBody) : {};
}

async function startServer(
  handler: (
    req: IncomingMessage,
    res: ServerResponse,
    body: JsonRpcBody,
  ) => void | Promise<void>,
): Promise<{ url: string; close: () => Promise<void> }> {
  const server: Server = createServer((req, res) => {
    void (async () => {
      if (req.method === "GET") {
        res.writeHead(405, { "content-type": "text/plain" });
        res.end("method not allowed");
        return;
      }
      const body = req.method === "POST" ? await readJsonBody(req) : {};
      await handler(req, res, body);
    })().catch((error) => {
      res.writeHead(500, { "content-type": "text/plain" });
      res.end(String(error));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    },
  };
}

interface ModernServerOptions {
  versions?: string[];
  tools?: Array<{ name: string; description?: string; inputSchema?: Record<string, unknown> }>;
  pages?: Array<{
    tools: Array<{ name: string; description?: string; inputSchema?: Record<string, unknown> }>;
    nextCursor?: string;
  }>;
  /** Return SSE-framed responses instead of plain JSON. */
  sse?: boolean;
  /** Return an input_required result for tools/call. */
  inputRequired?: boolean;
}

function startModernServer(options: ModernServerOptions = {}) {
  const versions = options.versions ?? [MCP_STATELESS_PROTOCOL_VERSION];
  const requests: RecordedPost[] = [];

  const handler = async (
    req: IncomingMessage,
    res: ServerResponse,
    body: JsonRpcBody,
  ): Promise<void> => {
    requests.push({ headers: req.headers, body: body as Record<string, unknown> });
    const id = body.id;
    const accept = String(req.headers.accept ?? "");
    if (
      !accept.includes("application/json") ||
      !accept.includes("text/event-stream")
    ) {
      res.writeHead(406, { "content-type": "text/plain" });
      res.end("accept must include application/json and text/event-stream");
      return;
    }
    const method = typeof body.method === "string" ? body.method : "";
    const headerMethod = req.headers["mcp-method"];
    if (headerMethod !== method) {
      sendRpcError(
        res,
        400,
        id,
        -32020,
        "mcp-method header does not match the request body's method",
      );
      return;
    }
    const headerVersion = req.headers["mcp-protocol-version"];
    const params = body.params ?? {};
    const meta = params._meta;
    if (
      typeof meta !== "object" ||
      meta === null ||
      typeof (meta as Record<string, unknown>)[
        "io.modelcontextprotocol/protocolVersion"
      ] !== "string" ||
      typeof (meta as Record<string, unknown>)[
        "io.modelcontextprotocol/clientCapabilities"
      ] !== "object" ||
      (meta as Record<string, unknown>)[
        "io.modelcontextprotocol/clientCapabilities"
      ] === null ||
      typeof (meta as Record<string, unknown>)[
        "io.modelcontextprotocol/clientInfo"
      ] !== "object"
    ) {
      sendRpcError(
        res,
        400,
        id,
        -32602,
        "params._meta must be an object carrying the required 'io.modelcontextprotocol/protocolVersion' and 'io.modelcontextprotocol/clientCapabilities' envelope keys",
      );
      return;
    }
    const envelope = meta as Record<string, unknown>;
    const bodyVersion = envelope["io.modelcontextprotocol/protocolVersion"];
    if (typeof headerVersion !== "string" || headerVersion !== bodyVersion) {
      sendRpcError(
        res,
        400,
        id,
        -32020,
        "mcp-protocol-version header does not match the request envelope's protocol version",
      );
      return;
    }
    if (!versions.includes(headerVersion)) {
      sendRpcError(res, 400, id, -32022, "Unsupported protocol version", {
        supported: versions,
        requested: headerVersion,
      });
      return;
    }
    if (method === "initialize") {
      sendRpcError(res, 404, id, -32601, "Method not found", "initialize");
      return;
    }
    if (method === "tools/call") {
      const headerName = req.headers["mcp-name"];
      if (headerName !== params.name) {
        sendRpcError(
          res,
          400,
          id,
          -32020,
          "mcp-name header does not match the request body's 'name' parameter",
        );
        return;
      }
      if (options.inputRequired) {
        sendJson(res, 200, {
          jsonrpc: "2.0",
          id,
          result: {
            resultType: "input_required",
            requestState: "state-1",
            inputRequests: {},
          },
        });
        return;
      }
      const payload = {
        jsonrpc: "2.0",
        id,
        result: {
          resultType: "complete",
          content: [
            {
              type: "text",
              text: `${String(params.name)}:${
                typeof params.arguments === "object"
                  ? JSON.stringify(params.arguments)
                  : ""
              }`,
            },
          ],
          ...(params.name === "fail" ? { isError: true } : {}),
        },
      };
      if (options.sse) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end(`event: message\ndata: ${JSON.stringify(payload)}\n\n`);
      } else {
        sendJson(res, 200, payload);
      }
      return;
    }
    if (method === "tools/list") {
      const cursor =
        typeof params.cursor === "string" ? params.cursor : undefined;
      let tools;
      let nextCursor: string | undefined;
      if (options.pages) {
        const pageIndex = cursor ? Number(cursor.replace(/^page-/, "")) : 0;
        const page = options.pages[pageIndex] ?? { tools: [] };
        tools = page.tools;
        nextCursor = page.nextCursor;
      } else {
        tools = options.tools ?? [];
      }
      const result = {
        resultType: "complete",
        cacheScope: "private",
        ...(nextCursor ? { nextCursor } : {}),
        tools,
      };
      sendJson(res, 200, { jsonrpc: "2.0", id, result });
      return;
    }
    sendRpcError(res, 404, id, -32601, "Method not found", method);
  };

  return { start: () => startServer(handler), requests };
}

function startLegacyServer(requests: RecordedPost[]) {
  const handler = async (
    req: IncomingMessage,
    res: ServerResponse,
    body: JsonRpcBody,
  ): Promise<void> => {
    requests.push({ headers: req.headers, body: body as Record<string, unknown> });
    if (body.id === undefined) {
      res.writeHead(202);
      res.end();
      return;
    }
    const id = body.id;
    if (body.method === "initialize") {
      sendJson(res, 200, {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2025-11-25",
          capabilities: { tools: {} },
          serverInfo: { name: "legacy-fake", version: "0.1.0" },
        },
      });
      return;
    }
    if (body.method === "tools/list") {
      sendJson(res, 200, {
        jsonrpc: "2.0",
        id,
        result: { tools: [{ name: "legacy_echo", description: "legacy tool" }] },
      });
      return;
    }
    if (body.method === "tools/call") {
      sendJson(res, 200, {
        jsonrpc: "2.0",
        id,
        result: { content: [{ type: "text", text: "legacy-ok" }] },
      });
      return;
    }
    sendRpcError(res, 200, id, -32601, "Method not found");
  };
  return { start: () => startServer(handler), requests };
}

it("speaks the stateless 2026-07-28 protocol with envelope, headers and pagination", async () => {
  const modern = startModernServer({
    pages: [
      {
        tools: [{ name: "alpha", description: "A", inputSchema: { type: "object" } }],
        nextCursor: "page-1",
      },
      { tools: [{ name: "beta", description: "B" }] },
    ],
  });
  const server = await modern.start();
  try {
    const client = new StatelessHttpMcpClient(new URL(server.url));
    const listed = await client.listTools();
    assert.deepEqual(
      listed.tools.map((tool) => tool.name),
      ["alpha", "beta"],
    );
    assert.equal(modern.requests.length, 2);

    const first = modern.requests[0]!;
    assert.equal(first.headers["mcp-protocol-version"], MCP_STATELESS_PROTOCOL_VERSION);
    assert.equal(first.headers["mcp-method"], "tools/list");
    assert.equal(first.headers["mcp-name"], undefined);
    assert.match(String(first.headers["accept"]), /application\/json/);
    assert.match(String(first.headers["accept"]), /text\/event-stream/);
    assert.equal(first.headers["content-type"], "application/json");
    const meta = (first.body.params as { _meta: Record<string, unknown> })._meta;
    assert.equal(
      meta["io.modelcontextprotocol/protocolVersion"],
      MCP_STATELESS_PROTOCOL_VERSION,
    );
    assert.deepEqual(meta["io.modelcontextprotocol/clientCapabilities"], {});
    assert.deepEqual(meta["io.modelcontextprotocol/clientInfo"], {
      name: "opensuperagent",
      version: "0.1.1",
    });
    const second = modern.requests[1]!;
    assert.equal((second.body.params as Record<string, unknown>).cursor, "page-1");

    const result = await client.callTool({ name: "alpha", arguments: { q: 7 } });
    const call = modern.requests[2]!;
    assert.equal(call.headers["mcp-method"], "tools/call");
    assert.equal(call.headers["mcp-name"], "alpha");
    assert.deepEqual((call.body.params as Record<string, unknown>).arguments, { q: 7 });
    assert.equal(resultText(result), 'alpha:{"q":7}');
    await client.close();
  } finally {
    await server.close();
  }
});

it("negotiates protocol version from -32022 and parses SSE responses", async () => {
  const modern = startModernServer({
    versions: ["2026-07-29"],
    sse: true,
    tools: [{ name: "echo" }],
  });
  const server = await modern.start();
  try {
    const client = new StatelessHttpMcpClient(new URL(server.url), {
      protocolVersion: "2026-07-28",
    });
    const listed = await client.listTools();
    assert.deepEqual(listed.tools.map((tool) => tool.name), ["echo"]);
    assert.equal(modern.requests.length, 2);
    assert.equal(modern.requests[0]!.headers["mcp-protocol-version"], "2026-07-28");
    assert.equal(modern.requests[1]!.headers["mcp-protocol-version"], "2026-07-29");
    const meta = (modern.requests[1]!.body.params as { _meta: Record<string, unknown> })
      ._meta;
    assert.equal(meta["io.modelcontextprotocol/protocolVersion"], "2026-07-29");

    const result = await client.callTool({ name: "echo", arguments: { text: "sse" } });
    assert.equal(resultText(result), 'echo:{"text":"sse"}');
  } finally {
    await server.close();
  }
});

it("rejects servers that request unsupported interactive input", async () => {
  const modern = startModernServer({ inputRequired: true, tools: [{ name: "ask" }] });
  const server = await modern.start();
  try {
    const client = new StatelessHttpMcpClient(new URL(server.url));
    await assert.rejects(
      client.callTool({ name: "ask", arguments: {} }),
      /input_required/,
    );
  } finally {
    await server.close();
  }
});

it("registers a modern HTTP server through McpClientManager and calls its tools", async () => {
  const modern = startModernServer({
    tools: [
      {
        name: "echo",
        description: "Echo args",
        inputSchema: { type: "object", properties: { text: { type: "string" } } },
      },
      { name: "fail" },
    ],
  });
  const server = await modern.start();
  try {
    const manager = new McpClientManager(
      [{ name: "doris", enabled: true, transport: { type: "http", url: server.url } }],
      silent,
    );
    await manager.initialize();
    const [view] = manager.listServers();
    assert.equal(view!.status, "connected");
    assert.deepEqual(
      view!.tools.map((tool) => tool.exposedName),
      ["mcp__doris__echo", "mcp__doris__fail"],
    );
    // Legacy initialize is attempted first, rejected by the modern server,
    // then the stateless client takes over.
    assert.equal(modern.requests[0]!.body.method, "initialize");
    assert.equal(modern.requests[0]!.headers["mcp-method"], undefined);

    assert.equal(
      await manager.callTool("mcp__doris__echo", { text: "hi" }),
      'echo:{"text":"hi"}',
    );
    await assert.rejects(
      manager.callTool("mcp__doris__fail", {}),
      /MCP tool mcp__doris__fail failed/,
    );
    await manager.close();
  } finally {
    await server.close();
  }
});

it("keeps legacy HTTP servers working through the SDK initialize flow", async () => {
  const requests: RecordedPost[] = [];
  const server = await startLegacyServer(requests).start();
  try {
    const manager = new McpClientManager(
      [{ name: "legacy", enabled: true, transport: { type: "http", url: server.url } }],
      silent,
    );
    await manager.initialize();
    const [view] = manager.listServers();
    assert.equal(view!.status, "connected");
    assert.deepEqual(
      view!.tools.map((tool) => tool.exposedName),
      ["mcp__legacy__legacy_echo"],
    );
    assert.equal(requests[0]!.body.method, "initialize");
    assert.equal(await manager.callTool("mcp__legacy__legacy_echo", {}), "legacy-ok");
    await manager.close();
  } finally {
    await server.close();
  }
});

it("reports the legacy error when both legacy and stateless connection attempts fail", async () => {
  const server = await startServer((_req, res, body) => {
    res.writeHead(500, { "content-type": "text/plain" });
    res.end(`legacy down ${String(body.method)}`);
  });
  try {
    const manager = new McpClientManager(
      [{ name: "broken", enabled: true, transport: { type: "http", url: server.url } }],
      silent,
    );
    await manager.initialize();
    const [view] = manager.listServers();
    assert.equal(view!.status, "failed");
    assert.match(view!.error ?? "", /500|legacy down/);
    await manager.close();
  } finally {
    await server.close();
  }
});
