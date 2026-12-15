import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { it } from "node:test";
import type { SelfCheckReport } from "../src/api/self-check.js";
import { ApiServer } from "../src/api/server.js";
import { App } from "../src/app.js";
import { importSeed } from "../src/catalog/index.js";
import { loadConfig } from "../src/config.js";
import { removeTempDir } from "./helpers/harness.js";

async function harness(configure?: (config: ReturnType<typeof loadConfig>) => void) {
  const dir = mkdtempSync(join(tmpdir(), "osa-selfcheck-"));
  const config = loadConfig(resolve("config.example.yaml"));
  config.instance.data_root = dir;
  config.console.listen = "127.0.0.1:0";
  configure?.(config);
  const app = await App.create(config, { legacyLlm: null });
  await importSeed(app.store, resolve("teams/developer"));
  const api = new ApiServer(app);
  await api.start();
  return {
    app,
    run() {
      return fetch(`${api.url}/api/system/self-check`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
    },
    async close() {
      await api.stop();
      await app.stop();
      await removeTempDir(dir);
    },
  };
}

function byId(report: SelfCheckReport) {
  return new Map(report.checks.map((check) => [check.id, check]));
}

async function mockProvider(status: number) {
  const upstream = createServer((_req, res) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(
      status === 200
        ? JSON.stringify({
            choices: [{ message: { role: "assistant", content: "OK" } }],
          })
        : JSON.stringify({ error: "upstream failure" }),
    );
  });
  await new Promise<void>((done) => upstream.listen(0, "127.0.0.1", done));
  const port = (upstream.address() as AddressInfo).port;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    async close() {
      await new Promise<void>((done) => {
        upstream.close(() => done());
        upstream.closeAllConnections();
      });
    },
  };
}

it("reports warnings when no model routes are configured", async () => {
  const h = await harness();
  try {
    const response = await h.run();
    assert.equal(response.status, 200);
    const report = (await response.json()) as SelfCheckReport;
    const checks = byId(report);
    assert.equal(report.status, "warning");
    assert.equal(checks.get("database")?.status, "ok");
    assert.equal(checks.get("scheduler")?.status, "ok");
    assert.equal(checks.get("providers")?.status, "warning");
    assert.equal(checks.get("router")?.status, "warning");
    assert.equal(checks.get("worker")?.status, "warning");
    assert.equal(checks.get("worker:backend")?.status, "warning");
    assert.equal(checks.get("watchdog")?.status, "warning");
    assert.equal(checks.get("mcp")?.status, "skipped");
  } finally {
    await h.close();
  }
});

it("reports the connection state of configured MCP servers", async () => {
  const h = await harness((config) => {
    config.mcpServers = [
      {
        name: "broken",
        description: "Unavailable MCP server",
        enabled: true,
        transport: { type: "stdio", command: "mcp-does-not-exist-12345" },
      },
      {
        name: "off",
        enabled: false,
        transport: { type: "http", url: "https://mcp.example.com/mcp" },
      },
    ];
  });
  try {
    const response = await h.run();
    assert.equal(response.status, 200);
    const report = (await response.json()) as SelfCheckReport;
    const checks = byId(report);
    assert.equal(checks.get("mcp:broken")?.status, "error");
    assert.match(checks.get("mcp:broken")?.detail ?? "", /stdio/);
    assert.equal(checks.get("mcp:off")?.status, "skipped");
    assert.equal(report.status, "error");
  } finally {
    await h.close();
  }
});

it("probes a configured provider and never exposes credentials", async () => {
  const upstream = await mockProvider(200);
  const h = await harness();
  try {
    await h.app.settings.saveProvider({
      id: "probe",
      name: "Probe",
      protocol: "openai-compatible",
      baseUrl: upstream.baseUrl,
      apiKey: "sk-selfcheck-secret",
      models: ["probe-model"],
      maxTokens: 8192,
    });
    await h.app.settings.saveRouting({
      router: { providerId: "probe", model: "probe-model" },
      worker: { providerId: "probe", model: "probe-model" },
      watchdog: null,
      profiles: {},
    });

    const response = await h.run();
    assert.equal(response.status, 200);
    const report = (await response.json()) as SelfCheckReport;
    const checks = byId(report);
    assert.equal(checks.get("provider:probe")?.status, "ok");
    assert.ok(typeof checks.get("provider:probe")?.latencyMs === "number");
    assert.equal(checks.get("database")?.status, "ok");
    assert.equal(checks.get("worker")?.status, "ok");
    assert.equal(checks.get("worker:backend")?.status, "ok");
    assert.match(checks.get("worker:backend")?.detail ?? "", /probe \/ probe-model/);
    assert.equal(checks.get("watchdog")?.status, "ok");
    assert.ok(!JSON.stringify(report).includes("sk-selfcheck-secret"));
  } finally {
    await h.close();
    await upstream.close();
  }
});

it("reports an error when a provider probe fails", async () => {
  const upstream = await mockProvider(500);
  const h = await harness();
  try {
    await h.app.settings.saveProvider({
      id: "broken",
      name: "Broken",
      protocol: "openai-compatible",
      baseUrl: upstream.baseUrl,
      apiKey: "",
      models: ["probe-model"],
      maxTokens: 8192,
    });
    await h.app.settings.saveRouting({
      router: { providerId: "broken", model: "probe-model" },
      worker: { providerId: "broken", model: "probe-model" },
      watchdog: null,
      profiles: {},
    });

    const response = await h.run();
    assert.equal(response.status, 200);
    const report = (await response.json()) as SelfCheckReport;
    const check = byId(report).get("provider:broken");
    assert.equal(check?.status, "error");
    assert.match(check?.error ?? "", /HTTP 500/);
    assert.equal(report.status, "error");
  } finally {
    await h.close();
    await upstream.close();
  }
});
