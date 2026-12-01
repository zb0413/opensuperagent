import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mergeModelParams,
  modelSamplingParams,
} from "../src/llm/sampling.js";
import type { LlmConfig } from "../src/llm/types.js";

const base: LlmConfig = {
  provider: "probe",
  baseUrl: "http://127.0.0.1:9999/v1",
  apiKey: "key",
  routerModel: "router",
  workerModel: "worker",
  maxTokens: 8192,
  temperature: 0.2,
  topP: 0.9,
  samplingParams: { top_k: 20, repetition_penalty: 1.05 },
};

test("role overrides replace named fields and merge the sampling map", () => {
  const merged = mergeModelParams(base, {
    temperature: 0.6,
    samplingParams: { top_k: 5 },
  });
  assert.equal(merged.maxTokens, 8192);
  assert.equal(merged.temperature, 0.6);
  assert.equal(merged.topP, 0.9);
  assert.deepEqual(merged.samplingParams, {
    top_k: 5,
    repetition_penalty: 1.05,
  });
  assert.deepEqual(modelSamplingParams(merged), {
    top_k: 5,
    repetition_penalty: 1.05,
    temperature: 0.6,
    top_p: 0.9,
  });
});

test("undefined override fields are ignored", () => {
  const merged = mergeModelParams(base, {
    temperature: undefined,
    maxTokens: 4096,
  });
  assert.equal(merged.temperature, 0.2);
  assert.equal(merged.maxTokens, 4096);
  assert.equal(mergeModelParams(base), base);
});
