import type {
  ContextUsage,
  EstimateInput,
  TokenUsage,
  UsageMonitorLike,
} from "./types.js";

/** Cheap, dependency-free token estimate: chars * configurable ratio. */
export function estimateTokens(text: string, tokensPerChar: number): number {
  if (!text) return 0;
  const ratio = Number.isFinite(tokensPerChar) && tokensPerChar > 0 ? tokensPerChar : 0.35;
  return Math.ceil(text.length * ratio);
}

/** Combine opportunistic real usage into a single sample. */
export function mergeTokenUsage(
  current: TokenUsage | undefined,
  next: TokenUsage,
): TokenUsage {
  const inputTokens = next.inputTokens ?? current?.inputTokens;
  const outputTokens = next.outputTokens ?? current?.outputTokens;
  return {
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
  };
}

/**
 * Compute the context-window occupancy for a Run. Real SDK usage wins when
 * available; otherwise the character-based estimate is used for the ratio.
 */
export function computeUsage(input: EstimateInput): ContextUsage {
  const { texts, limits, tokensPerChar, real } = input;
  const estimatedTokens = texts.reduce(
    (total, text) => total + estimateTokens(text ?? "", tokensPerChar),
    0,
  );
  const contextWindow =
    Number.isFinite(limits.contextWindow) && limits.contextWindow > 0
      ? limits.contextWindow
      : 1;
  const used = real?.inputTokens ?? estimatedTokens;
  const ratio = used / contextWindow;
  return {
    estimatedTokens,
    contextWindow,
    ratio,
    ...(real?.inputTokens !== undefined ? { inputTokens: real.inputTokens } : {}),
    ...(real?.outputTokens !== undefined ? { outputTokens: real.outputTokens } : {}),
    real: real?.inputTokens !== undefined || real?.outputTokens !== undefined,
  };
}

/**
 * Per-Run sampler. Text is sampled by the caller at prompt assembly; real
 * token usage is captured opportunistically from SDK events when exposed.
 */
export class UsageMonitor implements UsageMonitorLike {
  private real: TokenUsage = {};

  sample(input: Omit<EstimateInput, "real">): ContextUsage {
    return computeUsage({ ...input, real: this.real });
  }

  capture(usage: TokenUsage): void {
    this.real = mergeTokenUsage(this.real, usage);
  }

  reset(): void {
    this.real = {};
  }

  snapshot(): TokenUsage {
    return { ...this.real };
  }
}

/**
 * Read token usage from an SDK event payload when the provider exposes it.
 * Supports OpenAI-style (prompt_tokens/completion_tokens), Anthropic-style
 * (input_tokens/output_tokens) and nested `usage` objects.
 */
export function usageFromPayload(payload: unknown): TokenUsage | null {
  if (!payload || typeof payload !== "object") return null;
  const record = payload as Record<string, unknown>;
  const sources: Record<string, unknown>[] = [record];
  if (record.usage && typeof record.usage === "object")
    sources.push(record.usage as Record<string, unknown>);
  const message = record.message;
  if (message && typeof message === "object") {
    const msg = message as Record<string, unknown>;
    sources.push(msg);
    if (msg.usage && typeof msg.usage === "object")
      sources.push(msg.usage as Record<string, unknown>);
  }
  let inputTokens: number | undefined;
  let outputTokens: number | undefined;
  for (const source of sources) {
    inputTokens ??= numberField(source, [
      "input_tokens",
      "prompt_tokens",
      "inputTokens",
      "promptTokens",
    ]);
    outputTokens ??= numberField(source, [
      "output_tokens",
      "completion_tokens",
      "outputTokens",
      "completionTokens",
    ]);
  }
  if (inputTokens === undefined && outputTokens === undefined) return null;
  return {
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
  };
}

function numberField(
  record: Record<string, unknown>,
  fields: readonly string[],
): number | undefined {
  for (const field of fields) {
    const value = record[field];
    if (typeof value === "number" && Number.isFinite(value) && value >= 0)
      return Math.trunc(value);
  }
  return undefined;
}
