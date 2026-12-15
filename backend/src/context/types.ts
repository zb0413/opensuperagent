import type { ContextLimitsConfig } from "../config.js";
import type { ModelLimits, TokenUsage } from "../llm/types.js";

export type { ContextLimitsConfig, ModelLimits, TokenUsage };

/** Estimated/real occupancy of the model context window for one Run. */
export interface ContextUsage {
  estimatedTokens: number;
  contextWindow: number;
  ratio: number;
  inputTokens?: number;
  outputTokens?: number;
  /** Whether real SDK usage was captured (false means estimate-only). */
  real: boolean;
}

export interface CompactionCard {
  /** Text to inject into the system prompt for the current/next Run. */
  text: string;
  /** Stable AgentMemory key the card is persisted under. */
  memoryKey: string;
  estimatedTokens: number;
  createdAt: string;
}

export interface EstimateInput {
  /** All text that will be sent as prompt/system context this Run. */
  texts: Array<string | undefined | null>;
  limits: ModelLimits;
  tokensPerChar: number;
  real?: TokenUsage;
}

export interface UsageMonitorLike {
  sample(input: EstimateInput): ContextUsage;
  capture(usage: TokenUsage): void;
  reset(): void;
}
