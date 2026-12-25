import assert from "node:assert/strict";
import { it } from "node:test";
import type { CostPricingConfig } from "../src/config.js";
import type { JournalEvent } from "../src/events/bus.js";
import type { Run, Task } from "../src/types.js";
import {
  computeChainCost,
  computeTaskCost,
  formatCost,
  formatTokens,
  resolvePricing,
} from "../src/tasks/cost.js";

function event(
  id: string,
  kind: string,
  at: string,
  summary = kind,
  payload: unknown = {},
): JournalEvent {
  return { id, scope: "task_1", kind, summary, payload, createdAt: at };
}

function task(overrides: Partial<Task> = {}): Task {
  return {
    id: "task_1",
    ownerId: "owner",
    objective: "test",
    definition: {
      id: "dev-triage",
      description: "",
      systemPrompt: "",
      model: "deepseek-flash",
      provider: "DeepSeek",
      tools: [],
      skills: [],
    },
    originTriggerId: "trg_1",
    workspacePath: "/tmp/ws",
    status: "completed",
    result: null,
    createdAt: "2026-12-21T03:15:35.000Z",
    updatedAt: "2026-12-21T03:20:00.000Z",
    ...overrides,
  } as Task;
}

function run(
  id: string,
  from: string,
  to: string,
  inputTokens: number | null,
  outputTokens: number | null,
): Run {
  return {
    id,
    sessionId: "sess_1",
    status: "completed",
    inputTokens,
    outputTokens,
    createdAt: from,
    updatedAt: to,
  };
}

const pricing: CostPricingConfig = {
  currency: "USD",
  models: {
    "DeepSeek/deepseek-flash": { inputPerMillion: 2, outputPerMillion: 8 },
    "DeepSeek/*": { inputPerMillion: 4, outputPerMillion: 12 },
    "*": { inputPerMillion: 10, outputPerMillion: 20 },
  },
};

it("resolves pricing from exact, provider wildcard, global wildcard and missing config", () => {
  assert.deepEqual(resolvePricing(pricing, "DeepSeek", "deepseek-flash"), {
    inputPerMillion: 2,
    outputPerMillion: 8,
  });
  assert.deepEqual(resolvePricing(pricing, "deepseek", "deepseek-flash"), {
    inputPerMillion: 2,
    outputPerMillion: 8,
  });
  assert.deepEqual(resolvePricing(pricing, "DeepSeek", "other"), {
    inputPerMillion: 4,
    outputPerMillion: 12,
  });
  assert.deepEqual(resolvePricing(pricing, "Other", "model"), {
    inputPerMillion: 10,
    outputPerMillion: 20,
  });
  assert.equal(resolvePricing(undefined, "DeepSeek", "deepseek-flash"), null);
  assert.equal(resolvePricing({ currency: "USD", models: {} }, "DeepSeek", "x"), null);
});

it("aggregates tokens, flags estimated/missing usage and estimates cost only when priced", () => {
  const events: JournalEvent[] = [
    event("e1", "prompt", "2026-12-21T03:15:35.100Z"),
    event("e2", "tool", "2026-12-21T03:15:40.100Z", "read"),
    event("e3", "tool_result", "2026-12-21T03:15:40.200Z", "read → ...", { isError: true }),
    event("e4", "context_usage", "2026-12-21T03:15:50.200Z", "Context occupancy 42%", {
      runId: "run_1",
      estimatedTokens: 42000,
      contextWindow: 100000,
      ratio: 0.42,
      real: false,
      compacted: false,
    }),
    event("e5", "context_usage", "2026-12-21T03:18:00.000Z", "Context occupancy 61%", {
      runId: "run_2",
      estimatedTokens: 61000,
      contextWindow: 100000,
      ratio: 0.61,
      real: true,
      compacted: true,
    }),
  ];
  const runs: Run[] = [
    run("run_1", "2026-12-21T03:15:35.000Z", "2026-12-21T03:15:50.400Z", 1000, 200),
    run("run_2", "2026-12-21T03:17:00.000Z", "2026-12-21T03:18:00.000Z", 5000, null),
    run("run_3", "2026-12-21T03:19:00.000Z", "2026-12-21T03:19:30.000Z", null, null),
  ];

  const stats = computeTaskCost(task(), events, runs, { pricing });
  assert.equal(stats.totalInputTokens, 6000);
  assert.equal(stats.totalOutputTokens, 200);
  assert.equal(stats.totalTokens, 6200);
  assert.equal(stats.toolCalls, 1);
  assert.equal(stats.toolErrors, 1);
  assert.equal(stats.estimatedRuns, 1);
  assert.equal(stats.missingUsageRuns, 2); // run_2 missing output, run_3 no usage
  assert.equal(stats.pricedRuns, 2);
  assert.equal(stats.peakContextRatio, 0.61);
  assert.equal(stats.peakContextTokens, 61000);
  assert.equal(stats.compactedRuns, 1);
  assert.equal(stats.runs[0]?.usageSource, "estimated");
  assert.equal(stats.runs[1]?.usageSource, "real");
  assert.equal(stats.runs[1]?.missingOutput, true);
  assert.equal(stats.runs[2]?.usageSource, "missing");
  assert.equal(stats.unpricedTokens, 0);
  // (1000*2 + 200*8 + 5000*2) / 1e6 = 0.0136
  assert.equal(stats.cost, 0.0136);

  const tokensOnly = computeTaskCost(task(), events, runs);
  assert.equal(tokensOnly.totalTokens, 6200);
  assert.equal(tokensOnly.cost, null);
  assert.equal(tokensOnly.unpricedTokens, 6200);
});

it("reports unpriced tokens when only part of the runs match a price", () => {
  const customPricing: CostPricingConfig = {
    currency: "USD",
    models: { "DeepSeek/deepseek-flash": { inputPerMillion: 2, outputPerMillion: 8 } },
  };
  const stats = computeTaskCost(
    task({ definition: { ...task().definition, provider: "Other", model: "unknown" } }),
    [],
    [run("r1", "2026-12-21T03:15:35.000Z", "2026-12-21T03:15:50.000Z", 1000, 100)],
    { pricing: customPricing },
  );
  assert.equal(stats.totalTokens, 1100);
  assert.equal(stats.cost, null);
  assert.equal(stats.unpricedTokens, 1100);
});

it("aggregates a trace chain and ranks top consumers without double counting", () => {
  const stats = computeChainCost(
    "task_2",
    "trace_1",
    "trace",
    [
      computeTaskCost(
        task(),
        [],
        [run("r1", "2026-12-21T03:15:35.000Z", "2026-12-21T03:15:50.000Z", 1000, 200)],
        { pricing },
      ),
      computeTaskCost(
        task({ id: "task_2", definition: { ...task().definition, id: "backend" } }),
        [],
        [run("r2", "2026-12-21T03:16:00.000Z", "2026-12-21T03:16:30.000Z", 3000, 600)],
        { pricing },
      ),
    ],
    pricing,
  );
  assert.equal(stats.scope, "trace");
  assert.equal(stats.taskCount, 2);
  assert.equal(stats.totalInputTokens, 4000);
  assert.equal(stats.totalOutputTokens, 800);
  assert.equal(stats.totalTokens, 4800);
  assert.equal(stats.currency, "USD");
  assert.equal(stats.totalCost, 0.0144); // (4000*2 + 800*8)/1e6
  assert.equal(stats.topConsumers[0]?.taskId, "task_2");
  assert.equal(stats.topConsumers[0]?.share, 75);
  assert.equal(stats.topConsumers[1]?.share, 25);
  assert.equal(formatTokens(1_250_000), "1.25M");
  assert.equal(formatTokens(12_300), "12.3k");
  assert.equal(formatCost(null, null), "仅 token（未配置单价）");
  assert.equal(formatCost(0.0144, "USD"), "USD 0.0144");
});
