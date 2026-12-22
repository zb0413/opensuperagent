import { LlmClient } from "./client.js";
import type { LlmConfig, ModelLimits } from "./types.js";
import { DEFAULT_MAX_TOKENS } from "../defaults.js";

export const FALLBACK_CONTEXT_WINDOW = 128_000;
export const FALLBACK_MAX_TOKENS = DEFAULT_MAX_TOKENS;

interface CacheEntry {
  limits: ModelLimits;
  expiresAt: number;
}

export function configLimits(cfg: LlmConfig): ModelLimits {
  return {
    contextWindow: cfg.contextWindow ?? FALLBACK_CONTEXT_WINDOW,
    maxTokens: cfg.maxTokens ?? FALLBACK_MAX_TOKENS,
    source: cfg.contextWindow ?? cfg.maxTokens ? "config" : "default",
  };
}

/**
 * Resolves model context limits with precedence: probe > config > default.
 * Probing failures are silent and fall back to configured values so a flaky
 * provider never prevents a Run from starting.
 */
export class ModelCatalog {
  private readonly cache = new Map<string, CacheEntry>();

  constructor(
    private readonly probeEnabled: boolean,
    private readonly cacheTtlMs: number,
  ) {}

  private cacheKey(cfg: LlmConfig, modelId: string): string {
    return `${cfg.protocol ?? "openai-compatible"}|${cfg.baseUrl}|${modelId}`;
  }

  /** Resolve limits synchronously from config (no probe), used at init paths. */
  fromConfig(cfg: LlmConfig, _modelId: string): ModelLimits {
    return configLimits(cfg);
  }

  /** Resolve limits, probing GET /models when enabled and not cached. */
  async resolve(cfg: LlmConfig, modelId: string): Promise<ModelLimits> {
    const fallback = configLimits(cfg);
    if (!this.probeEnabled || !cfg.baseUrl) return fallback;

    const key = this.cacheKey(cfg, modelId);
    const cached = this.cache.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.limits;

    try {
      const client = new LlmClient(cfg);
      const infos = await client.modelInfo();
      const info =
        infos.find((item) => item.id === modelId) ??
        infos.find((item) => item.id.toLowerCase() === modelId.toLowerCase());
      const limits: ModelLimits =
        info?.contextWindow || info?.maxTokens
          ? {
              contextWindow: info.contextWindow ?? fallback.contextWindow,
              maxTokens: info.maxTokens ?? fallback.maxTokens,
              source: "probe",
            }
          : fallback;
      this.cache.set(key, {
        limits,
        expiresAt: Date.now() + this.cacheTtlMs,
      });
      return limits;
    } catch {
      // Do not cache failures: a transient outage should allow a later retry.
      return fallback;
    }
  }
}
