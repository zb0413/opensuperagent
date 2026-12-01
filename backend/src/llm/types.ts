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

export interface ChatTool {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}
