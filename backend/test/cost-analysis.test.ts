import assert from "node:assert/strict";
import { it } from "node:test";
import { resolve } from "node:path";
import { loadConfig } from "../src/config.js";
import { importSeed } from "../src/catalog/index.js";
import { App } from "../src/app.js";
import { ApiServer } from "../src/api/server.js";
import { httpServer, jsonBody, removeTempDir } from "./helpers/harness.js";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CostChainStats } from "../src/tasks/cost.js";

it("runs cost analysis over the API and persists deterministic stats and narrative", async () => {
  const stub = await httpServer(async (req, res) => {
    const body = await jsonBody(req);
    const prompt = String(body.messages?.[1]?.content ?? "");
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        choices: [
          {
            message: {
              role: "assistant",
              content: `## 总览\n输入占比高，建议缩短上下文。promptHasTokens=${prompt.includes("总 token")}`,
            },
          },
        ],
      }),
    );
  });

  const dir = mkdtempSync(join(tmpdir(), "osa-cost-analysis-"));
  const config = loadConfig(resolve("config.example.yaml"));
  config.instance.data_root = dir;
  config.console.listen = "127.0.0.1:0";
  config.providers = [
    {
      name: "FakeCost",
      protocol: "openai-compatible",
      baseUrl: stub.url,
      apiKey: "test-key",
      models: ["fake-model"],
    },
  ];
  config.router = {
    ...config.router,
    provider: "FakeCost",
    model: "fake-model",
  };
  config.worker = {
    ...config.worker,
    provider: "FakeCost",
    model: "fake-model",
  };
  config.analysis = { provider: "FakeCost", model: "fake-model" };
  config.cost_pricing = {
    currency: "USD",
    models: { "FakeCost/fake-model": { inputPerMillion: 2, outputPerMillion: 8 } },
  };

  const app = await App.create(config, { legacyLlm: null });
  await importSeed(app.store, resolve("teams/developer"));
  const api = new ApiServer(app);
  await api.start();

  try {
    const task = await app.store.tasks.insert({
      ownerId: "owner",
      objective: "analyze token cost",
      definition: {
        id: "backend",
        description: "",
        systemPrompt: "",
        model: "fake-model",
        provider: "FakeCost",
        tools: [],
        skills: [],
      },
      originTriggerId: "trg_cost",
      workspacePath: "/tmp/ws",
      status: "completed",
    });
    const session = await app.store.sessions.ensure(task.id, "/tmp/events.jsonl");
    const run = await app.store.runs.create(session.id);
    await app.store.runs.recordTokenUsage(run.id, 1000, 200);

    const response = await fetch(
      `${api.url}/api/tasks/${task.id}/cost-analysis`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ includeTrace: false }),
      },
    );
    assert.equal(response.status, 200);
    const payload = (await response.json()) as {
      analysis: { id: string; scope: string; stats: string; analysis: string; model: string };
    };
    assert.equal(payload.analysis.scope, "task");
    assert.equal(payload.analysis.model, "fakecost/fake-model");
    assert.match(payload.analysis.analysis, /promptHasTokens=true/);
    const stats = JSON.parse(payload.analysis.stats) as CostChainStats;
    assert.equal(stats.totalTokens, 1200);
    assert.equal(stats.totalCost, 0.0036);
    assert.equal(stats.currency, "USD");
    assert.equal(stats.pricedRuns, 1);

    const historyResponse = await fetch(
      `${api.url}/api/tasks/${task.id}/cost-analyses`,
    );
    assert.equal(historyResponse.status, 200);
    const history = (await historyResponse.json()) as {
      analyses: { id: string }[];
    };
    assert.equal(history.analyses[0]?.id, payload.analysis.id);
  } finally {
    await api.stop();
    await app.stop();
    await stub.close();
    await removeTempDir(dir);
  }
});
