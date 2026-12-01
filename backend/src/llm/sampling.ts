import type { LlmConfig } from "./types.js";

/**
 * Build the request-level sampling parameters for a resolved model.
 * Named fields take precedence over the generic map so explicit config wins.
 */
export function modelSamplingParams(cfg: LlmConfig): Record<string, unknown> | undefined {
  const params: Record<string, unknown> = { ...cfg.samplingParams };
  if (cfg.temperature !== undefined) params.temperature = cfg.temperature;
  if (cfg.topP !== undefined) params.top_p = cfg.topP;
  return Object.keys(params).length ? params : undefined;
}

/** Merge role overrides over the provider config (undefined fields are ignored). */
export function mergeModelParams(
  base: LlmConfig,
  override?: Partial<LlmConfig>,
): LlmConfig {
  if (!override) return base;
  const merged: LlmConfig = { ...base };
  for (const key of [
    "maxTokens",
    "contextWindow",
    "temperature",
    "topP",
  ] as const) {
    if (override[key] !== undefined) merged[key] = override[key];
  }
  if (override.samplingParams && Object.keys(override.samplingParams).length)
    merged.samplingParams = {
      ...base.samplingParams,
      ...override.samplingParams,
    };
  return merged;
}
