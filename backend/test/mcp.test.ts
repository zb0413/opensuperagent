import { it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config.js";
import { McpServersSchema } from "../src/mcp/schema.js";
import { McpClientManager } from "../src/mcp/client-manager.js";
import {
  buildMcpToolDescriptors,
  parseMcpToolName,
} from "../src/mcp/tool-bridge.js";
import { validateWorkerTools } from "../src/worker/definition.js";
import type { WorkerDefinitionSpec } from "../src/types.js";

const worker: WorkerDefinitionSpec = {
  id: "mcp-worker",
  description: "MCP test worker",
  systemPrompt: "test",
  model: "test-model",
  tools: [],
  skills: [],
};

const silent = { warn: () => {}, error: () => {} };

it("loads MCP servers from config with environment expansion", () => {
  const dir = mkdtempSync(join(tmpdir(), "opensuperagent-mcp-"));
  const path = join(dir, "config.yaml");
  process.env.MCP_TEST_TOKEN = "test-token";
  writeFileSync(
    path,
    [
      "mcpServers:",
      "  - name: local",
      "    description: Local tools",
      "    transport:",
      "      type: stdio",
      "      command: node",
      "      args: [server.js]",
      "      env:",
      "        TOKEN: ${MCP_TEST_TOKEN}",
      "  - name: remote",
      "    transport:",
      "      type: http",
      "      url: https://example.com/mcp",
      "      headers:",
      "        Authorization: Bearer ${MCP_TEST_TOKEN}",
    ].join("\n") + "\n",
  );
  const config = loadConfig(path);
  assert.equal(config.mcpServers.length, 2);
  assert.equal(config.mcpServers[0]!.enabled, true);
  assert.deepEqual(config.mcpServers[0]!.transport, {
    type: "stdio",
    command: "node",
    args: ["server.js"],
    env: { TOKEN: "test-token" },
  });
  const remote = config.mcpServers[1]!;
  assert.equal(remote.transport.type, "http");
  if (remote.transport.type === "http")
    assert.equal(remote.transport.headers?.Authorization, "Bearer test-token");
  delete process.env.MCP_TEST_TOKEN;
});

it("rejects invalid or duplicate MCP server registrations", () => {
  assert.throws(() =>
    McpServersSchema.parse([
      { name: "bad name", transport: { type: "stdio", command: "node" } },
    ]),
  );
  assert.throws(() =>
    McpServersSchema.parse([
      { name: "same", transport: { type: "stdio", command: "node" } },
      { name: "same", transport: { type: "http", url: "https://example.com" } },
    ]),
  );
  assert.throws(() =>
    McpServersSchema.parse([
      { name: "bad", transport: { type: "http", url: "not-a-url" } },
    ]),
  );
});

it("validates worker MCP references and tool allowlists", () => {
  validateWorkerTools(
    { ...worker, mcpServers: ["local"], mcpTools: { local: ["search"] } },
    { registeredMcpServers: new Set(["local"]) },
  );
  assert.throws(() =>
    validateWorkerTools(
      { ...worker, mcpServers: ["missing"] },
      { registeredMcpServers: new Set(["local"]) },
    ),
  );
  assert.throws(() =>
    validateWorkerTools({ ...worker, mcpTools: { local: [] } }),
  );
  assert.throws(() =>
    validateWorkerTools({ ...worker, mcpServers: ["local", "local"] }),
  );
  assert.throws(() =>
    validateWorkerTools({ ...worker, mcpServers: ["local"], mcpTools: { other: [] } }),
  );
});

it("namespaces MCP tools deterministically and resolves collisions", () => {
  const tools = buildMcpToolDescriptors("local", [
    { name: "a.b", description: "first" },
    { name: "a_b", description: "second" },
  ]);
  assert.equal(tools[0]!.exposedName, "mcp__local__a_b");
  assert.equal(tools[1]!.exposedName, "mcp__local__a_b_2");
  assert.deepEqual(parseMcpToolName(tools[0]!.exposedName), {
    server: "local",
    tool: "a_b",
  });
  assert.equal(parseMcpToolName("cli"), undefined);
});

it("filters tools by worker allowlist and dispatches by exposed name", async () => {
  const manager = new McpClientManager(
    [{ name: "local", enabled: true, transport: { type: "stdio", command: "node" } }],
    silent,
  );
  const calls: { name: string; args: unknown }[] = [];
  const client = {
    callTool: async ({ name, arguments: args }: { name: string; arguments: unknown }) => {
      calls.push({ name, args });
      return { content: [{ type: "text", text: "ok" }] };
    },
    close: async () => {},
  };
  const tools = buildMcpToolDescriptors("local", [
    { name: "search" },
    { name: "write" },
  ]);
  (manager as unknown as { initPromise: Promise<void> }).initPromise = Promise.resolve();
  (
    manager as unknown as {
      connections: Map<string, unknown>;
    }
  ).connections.set("local", { client, tools, status: "connected" });

  assert.deepEqual(
    manager.toolsFor({ ...worker, mcpServers: ["local"], mcpTools: { local: ["search"] } }),
    [tools[0]],
  );
  assert.equal(
    manager.toolsFor({ ...worker, mcpServers: ["local"], mcpTools: { local: ["missing"] } }).length,
    0,
  );
  assert.equal(await manager.callTool("mcp__local__write", { q: "x" }), "ok");
  assert.deepEqual(calls, [{ name: "write", args: { q: "x" } }]);
  await manager.close();
});

it("isolates a failed MCP server and keeps other tools available", async () => {
  const manager = new McpClientManager(
    [
      {
        name: "broken",
        enabled: false,
        transport: { type: "stdio", command: "missing-command" },
      },
      {
        name: "unreachable",
        enabled: true,
        transport: { type: "http", url: "http://127.0.0.1:1/mcp" },
      },
    ],
    silent,
  );
  await manager.initialize();
  const views = manager.listServers();
  assert.equal(views[0]!.status, "disabled");
  assert.equal(views[1]!.status, "failed");
  assert.deepEqual([...manager.registeredNames()], ["unreachable"]);
  assert.deepEqual(manager.toolsFor({ ...worker, mcpServers: ["unreachable"] }), []);
  await assert.rejects(manager.callTool("mcp__unreachable__x", {}));
  await manager.close();
});
