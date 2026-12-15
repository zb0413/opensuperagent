export interface LlmConfig {
  provider: string;
  protocol?: "openai-compatible" | "anthropic";
  baseUrl: string;
  apiKey: string;
  routerModel: string;
  workerModel: string;
  maxTokens?: number;
  contextWindow?: number;
  temperature?: number;
  topP?: number;
  /** Extra sampling parameters merged into the model request body. */
  samplingParams?: Record<string, unknown>;
}

/** Capability metadata discovered from a provider's `/models` response. */
export interface ModelInfo {
  id: string;
  contextWindow?: number;
  maxTokens?: number;
}

/** Where a resolved context limit came from. */
export type LimitSource = "probe" | "config" | "default";

export interface ModelLimits {
  contextWindow: number;
  maxTokens: number;
  source: LimitSource;
}

export interface TokenUsage {
  inputTokens?: number;
  outputTokens?: number;
}

export interface ChatTool {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}
