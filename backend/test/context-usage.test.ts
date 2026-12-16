import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  computeUsage,
  estimateTokens,
  mergeTokenUsage,
  UsageMonitor,
  usageFromPayload,
} from "../src/context/usage-monitor.js";
import type { ModelLimits } from "../src/llm/types.js";

const limits: ModelLimits = {
  contextWindow: 1000,
  maxTokens: 100,
  source: "config",
};

describe("context usage estimation", () => {
  it("estimates tokens by a configurable char ratio", () => {
    assert.equal(estimateTokens("a".repeat(100), 0.35), 35);
    assert.equal(estimateTokens("", 0.35), 0);
    assert.equal(estimateTokens("abc", 0), 2, "invalid ratio falls back to 0.35");
  });

  it("computes occupancy from texts and prefers real usage", () => {
    const estimate = computeUsage({
      texts: ["a".repeat(100), "b".repeat(100)],
      limits,
      tokensPerChar: 0.35,
    });
    assert.equal(estimate.estimatedTokens, 70);
    assert.equal(estimate.contextWindow, 1000);
    assert.equal(estimate.ratio, 0.07);
    assert.equal(estimate.real, false);

    const withReal = computeUsage({
      texts: ["a".repeat(100)],
      limits,
      tokensPerChar: 0.35,
      real: { inputTokens: 500, outputTokens: 20 },
    });
    assert.equal(withReal.ratio, 0.5, "real input tokens win for ratio");
    assert.equal(withReal.inputTokens, 500);
    assert.equal(withReal.outputTokens, 20);
    assert.equal(withReal.real, true);
  });

  it("merges opportunistic usage without dropping earlier fields", () => {
    assert.deepEqual(mergeTokenUsage({ inputTokens: 10 }, { outputTokens: 5 }), {
      inputTokens: 10,
      outputTokens: 5,
    });
    assert.deepEqual(mergeTokenUsage(undefined, { inputTokens: 7 }), {
      inputTokens: 7,
    });
  });

  it("parses token usage from common SDK payload shapes", () => {
    assert.deepEqual(
      usageFromPayload({ usage: { prompt_tokens: 12, completion_tokens: 3 } }),
      { inputTokens: 12, outputTokens: 3 },
    );
    assert.deepEqual(
      usageFromPayload({ message: { usage: { input_tokens: 8, output_tokens: 4 } } }),
      { inputTokens: 8, outputTokens: 4 },
    );
    assert.equal(usageFromPayload({ foo: "bar" }), null);
  });
});

describe("UsageMonitor", () => {
  it("accumulates captured usage and resets per Run", () => {
    const monitor = new UsageMonitor();
    monitor.capture({ inputTokens: 100 });
    monitor.capture({ outputTokens: 25 });
    assert.deepEqual(monitor.snapshot(), {
      inputTokens: 100,
      outputTokens: 25,
    });
    const usage = monitor.sample({
      texts: ["x"],
      limits,
      tokensPerChar: 0.35,
    });
    assert.equal(usage.ratio, 0.1);
    monitor.reset();
    assert.deepEqual(monitor.snapshot(), {});
  });
});
