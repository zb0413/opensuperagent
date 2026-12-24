import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { AgentMemoryService } from "../src/memory/service.js";
import {
  buildCompactionCard,
  compactionBlock,
  COMPACTION_MEMORY_PREFIX,
} from "../src/context/compactor.js";
import { ContextRun } from "../src/context/runtime.js";
import { EventBus } from "../src/events/bus.js";
import type { ContextLimitsConfig } from "../src/config.js";
import type { ModelLimits } from "../src/llm/types.js";
import { temporaryStore } from "./helpers/harness.js";

const config: ContextLimitsConfig = {
  probeEnabled: true,
  probeCacheTtlMs: 3_600_000,
  tokensPerChar: 0.1,
  compactionThresholdRatio: 0.5,
  onOverflow: "resume",
  sessionRotation: false,
  toolResult: {
    maxResultChars: 12_000,
    headRatio: 0.6,
    tailRatio: 0.2,
    dedupeEnabled: true,
    dedupeCacheSize: 32,
  },
};

const limits: ModelLimits = {
  contextWindow: 1000,
  maxTokens: 100,
  source: "probe",
};

describe("context compaction", () => {
  it("builds, persists and formats a compaction card", async () => {
    const h = await temporaryStore();
    try {
      const service = new AgentMemoryService(h.store.agentMemories);
      await service.saveDecision({
        workspaceKey: "/proj",
        topic: "Stack",
        decision: "Use TypeScript",
      });
      await service.savePitfall({
        workspaceKey: "/proj",
        error: "flaky test",
        resolution: "retry with backoff",
      });

      const card = await buildCompactionCard({
        service,
        workspaceKey: "/proj",
        sessionId: "ses-1",
        runId: "run-1",
        currentText: "Finish the migration and report status",
        tokensPerChar: 0.1,
      });

      assert.equal(card.memoryKey, `${COMPACTION_MEMORY_PREFIX}ses-1`);
      assert.match(card.text, /Compacted state/);
      assert.match(card.text, /Finish the migration/);
      assert.ok(card.estimatedTokens > 0);

      const persisted = await service.list({ workspaceKey: "/proj" });
      assert.ok(
        persisted.some((m) => m.key === card.memoryKey && m.kind === "fact"),
        "compaction card persisted as a fact memory",
      );
      assert.match(compactionBlock(card), /conversation has been compacted/);
    } finally {
      await h.close();
    }
  });

  it("triggers at threshold, emits events and records usage", async () => {
    const h = await temporaryStore();
    try {
      const service = new AgentMemoryService(h.store.agentMemories);
      const events: string[] = [];
      const bus = new EventBus(h.store);
      bus.on((e) => events.push(e.kind));

      const session = await h.store.sessions.ensure("test-worker", "events.sqlite");
      const run = await h.store.runs.create(session.id);
      const ctx = new ContextRun({
        config,
        limits,
        memory: service,
        workspaceKey: "/proj",
        sessionId: session.id,
        runId: run.id,
        scope: "worker",
        events: bus,
        store: h.store,
      });

      const prepared = await ctx.prepare(
        ["x".repeat(10_000)],
        "finish the task",
      );
      assert.equal(prepared.usage.ratio, 1);
      assert.match(prepared.injection, /conversation has been compacted/);

      const usage = await ctx.finish(["x".repeat(10_000)]);
      assert.equal(usage.ratio, 1);
      const updated = await h.store.runs.get(run.id);
      assert.equal(updated?.inputTokens, usage.estimatedTokens);

      assert.ok(events.includes("context_compaction"));
      assert.ok(events.includes("context_usage"));

      assert.equal(await ctx.handleOverflow("length", usage), true);
      assert.ok(events.includes("warning"));
      assert.equal(await ctx.handleOverflow("stop", usage), false);
    } finally {
      await h.close();
    }
  });
});
