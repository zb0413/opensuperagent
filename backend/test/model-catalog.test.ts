import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { parseModelInfo } from "../src/llm/client.js";
import {
  ModelCatalog,
  configLimits,
  FALLBACK_CONTEXT_WINDOW,
  FALLBACK_MAX_TOKENS,
} from "../src/llm/model-catalog.js";
import type { LlmConfig } from "../src/llm/types.js";

function cfg(overrides: Partial<LlmConfig> = {}): LlmConfig {
  return {
    provider: "p",
    protocol: "openai-compatible",
    baseUrl: "http://127.0.0.1:1/v1",
    apiKey: "k",
    routerModel: "m",
    workerModel: "m",
    ...overrides,
  };
}

describe("model capability parsing", () => {
  it("normalizes common provider fields and nested metadata", () => {
    assert.deepEqual(
      parseModelInfo({ id: "a", context_length: 64000, max_output_tokens: 2048 }),
      { id: "a", contextWindow: 64000, maxTokens: 2048 },
    );
    assert.deepEqual(
      parseModelInfo({ id: "b", metadata: { max_input_tokens: 200000 } }),
      { id: "b", contextWindow: 200000, maxTokens: undefined },
    );
    assert.deepEqual(
      parseModelInfo({ id: "c", contextWindow: "128000", maxTokens: "4096" }),
      { id: "c", contextWindow: 128000, maxTokens: 4096 },
    );
  });

  it("ignores invalid metadata and non-string ids", () => {
    assert.equal(parseModelInfo({ id: 5 }), null);
    assert.equal(parseModelInfo(null), null);
    assert.deepEqual(parseModelInfo({ id: "x", contextWindow: -1 }), {
      id: "x",
      contextWindow: undefined,
      maxTokens: undefined,
    });
  });
});

describe("ModelCatalog fallback chain", () => {
  it("uses config values then conservative defaults", () => {
    assert.equal(FALLBACK_MAX_TOKENS, 32_768);
    assert.deepEqual(configLimits(cfg()), {
      contextWindow: FALLBACK_CONTEXT_WINDOW,
      maxTokens: FALLBACK_MAX_TOKENS,
      source: "default",
    });
    const configured = configLimits(
      cfg({ contextWindow: 50000, maxTokens: 4096 }),
    );
    assert.deepEqual(configured, {
      contextWindow: 50000,
      maxTokens: 4096,
      source: "config",
    });
  });

  it("skips probing when disabled and returns config", async () => {
    const catalog = new ModelCatalog(false, 1000);
    const limits = await catalog.resolve(
      cfg({ contextWindow: 50000, maxTokens: 4096 }),
      "m",
    );
    assert.equal(limits.source, "config");
    assert.equal(limits.contextWindow, 50000);
  });

  it("falls back silently when probing fails", async () => {
    const catalog = new ModelCatalog(true, 1000);
    const limits = await catalog.resolve(
      cfg({ contextWindow: 50000, baseUrl: "http://127.0.0.1:1/v1" }),
      "m",
    );
    assert.equal(limits.source, "config");
    assert.equal(limits.contextWindow, 50000);
  });

  it("prefers probed values and caches them within TTL", async () => {
    let hits = 0;
    const server = createServer((req, res) => {
      hits++;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          data: [
            {
              id: "m",
              context_length: 131072,
              max_output_tokens: 8192,
            },
          ],
        }),
      );
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    try {
      const catalog = new ModelCatalog(true, 60_000);
      const base = cfg({
        baseUrl: `http://127.0.0.1:${port}/v1`,
        contextWindow: 50000,
        maxTokens: 4096,
      });
      const first = await catalog.resolve(base, "m");
      assert.deepEqual(first, {
        contextWindow: 131072,
        maxTokens: 8192,
        source: "probe",
      });
      const second = await catalog.resolve(base, "m");
      assert.deepEqual(second, first);
      assert.equal(hits, 1, "cached probe should not re-hit /models");
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
