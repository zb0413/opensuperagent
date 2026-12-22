import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { AgentMemoryService } from "../src/memory/service.js";
import { ContextRun } from "../src/context/runtime.js";
import { EventBus, type JournalEvent } from "../src/events/bus.js";
import type { ContextLimitsConfig } from "../src/config.js";
import type { ContextUsage } from "../src/context/types.js";
import type { ModelLimits } from "../src/llm/types.js";
import { temporaryStore } from "./helpers/harness.js";

process.env.DEFAULT_AGENT_TYPE ??= "pizza";

const limits: ModelLimits = {
  contextWindow: 128_000,
  maxTokens: 8192,
  source: "config",
};

const usage: ContextUsage = {
  estimatedTokens: 1834,
  contextWindow: limits.contextWindow,
  ratio: 1834 / limits.contextWindow,
  real: false,
};

function configFor(onOverflow: ContextLimitsConfig["onOverflow"]): ContextLimitsConfig {
  return {
    probeEnabled: false,
    probeCacheTtlMs: 3_600_000,
    tokensPerChar: 0.35,
    compactionThresholdRatio: 0.8,
    onOverflow,
    sessionRotation: false,
  };
}

async function withContextRun(
  onOverflow: ContextLimitsConfig["onOverflow"],
  fn: (ctx: ContextRun, events: JournalEvent[]) => void | Promise<void>,
): Promise<void> {
  const h = await temporaryStore();
  try {
    const events: JournalEvent[] = [];
    const bus = new EventBus(h.store);
    bus.on((event) => events.push(event));
    const ctx = new ContextRun({
      config: configFor(onOverflow),
      limits,
      memory: new AgentMemoryService(h.store.agentMemories),
      workspaceKey: "/proj",
      sessionId: "ses-response-length",
      runId: "run-response-length",
      scope: "worker",
      events: bus,
      store: h.store,
    });
    await fn(ctx, events);
    await new Promise((resolve) => setImmediate(resolve));
  } finally {
    await h.close();
  }
}

describe("response length overflow diagnostics", () => {
  it("never blocks, auto-compacts and emits a warning for every strategy", async () => {
    for (const strategy of ["error", "resume", "retry_trimmed"] as const) {
      await withContextRun(strategy, async (ctx, events) => {
        assert.equal(await ctx.handleOverflow("length", usage), true);

        const warning = events.find((item) => item.kind === "warning");
        assert.ok(warning, `expected a warning event for ${strategy}`);
        assert.match(warning.summary, /Model response length limit reached/);
        assert.doesNotMatch(warning.summary, /Context window exhausted/);
        assert.match(warning.summary, /context compacted, task continues/);
        assert.equal(warning.scope, "worker");

        const payload = warning.payload as Record<string, unknown>;
        assert.equal(payload.reason, "response_length");
        assert.equal(payload.stopReason, "length");
        assert.equal(payload.inputRatio, usage.ratio);
        assert.equal(payload.ratio, usage.ratio);
        assert.equal(payload.contextWindow, limits.contextWindow);
        assert.equal(payload.limitSource, limits.source);
        assert.equal(payload.compacted, true);
        assert.equal(typeof payload.memoryKey, "string");
        assert.equal(payload.responseLimit, undefined);
        assert.equal(payload.strategy, undefined);

        assert.ok(
          events.some((item) => item.kind === "context_compaction"),
          "auto compaction should emit context_compaction",
        );
      });
    }
  });

  it("carries clipped partial assistant output into the warning event", async () => {
    await withContextRun("resume", async (ctx, events) => {
      const partial = `PARTIAL_MARKER-${"x".repeat(5_000)}`;
      assert.equal(await ctx.handleOverflow("length", usage, partial), true);

      const warning = events.find((item) => item.kind === "warning");
      assert.ok(warning, "expected a warning event");
      const payload = warning.payload as Record<string, unknown>;
      assert.equal(typeof payload.partialOutput, "string");
      assert.equal((payload.partialOutput as string).length, 4_000);
      assert.equal(payload.partialOutputChars, 4_000);
      assert.match(payload.partialOutput as string, /^PARTIAL_MARKER-/);

      const compaction = events.find(
        (item) => item.kind === "context_compaction",
      );
      assert.ok(compaction, "expected a compaction event");
      assert.equal(
        (compaction.payload as Record<string, unknown>).reason,
        "response_length",
      );
    });
  });

  it("does not emit a warning for a normal stop", async () => {
    await withContextRun("error", async (ctx, events) => {
      assert.equal(await ctx.handleOverflow("stop", usage), false);
      assert.equal(events.some((item) => item.kind === "warning"), false);
      assert.equal(events.some((item) => item.kind === "context_compaction"), false);
    });
  });
});
