import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { LlmConfig, ModelInfo } from "./types.js";
import { DEFAULT_MAX_TOKENS } from "../defaults.js";

const CONTEXT_WINDOW_FIELDS = [
  "contextWindow",
  "context_window",
  "contextLength",
  "context_length",
  "maxContextTokens",
  "max_context_tokens",
  "max_input_tokens",
  "inputTokenLimit",
] as const;

const MAX_TOKENS_FIELDS = [
  "maxTokens",
  "max_tokens",
  "maxOutputTokens",
  "max_output_tokens",
  "max_completion_tokens",
  "outputTokenLimit",
] as const;

function readNumber(record: Record<string, unknown>, fields: readonly string[]): number | undefined {
  for (const field of fields) {
    const value = record[field];
    if (typeof value === "number" && Number.isFinite(value) && value > 0)
      return Math.trunc(value);
    if (typeof value === "string" && /^\d+$/.test(value.trim())) {
      const parsed = Number(value.trim());
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
  }
  return undefined;
}

/** Parse provider-specific `/models` metadata into a normalized capability. */
export function parseModelInfo(raw: unknown): ModelInfo | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.id !== "string" || !record.id) return null;
  const nested =
    record.metadata && typeof record.metadata === "object"
      ? (record.metadata as Record<string, unknown>)
      : {};
  const contextWindow =
    readNumber(record, CONTEXT_WINDOW_FIELDS) ?? readNumber(nested, CONTEXT_WINDOW_FIELDS);
  const maxTokens =
    readNumber(record, MAX_TOKENS_FIELDS) ?? readNumber(nested, MAX_TOKENS_FIELDS);
  return { id: record.id, contextWindow, maxTokens };
}

export function loadLlmConfig(
  cwd = process.cwd(),
  dataRoot?: string,
): LlmConfig | null {
  const fromEnvKey =
    process.env.DEEPSEEK_API_KEY ?? process.env.OPENSUPERAGENT_LLM_API_KEY;
  const baseUrl =
    process.env.OPENSUPERAGENT_LLM_BASE_URL ?? "https://api.deepseek.com";
  const routerModel =
    process.env.OPENSUPERAGENT_LLM_ROUTER_MODEL ?? "deepseek-flash";
  const workerModel =
    process.env.OPENSUPERAGENT_LLM_WORKER_MODEL ?? "deepseek-flash";

  const secretPaths = [
    resolve(cwd, "secrets/llm.json"),
    resolve(cwd, "data/secrets/llm.json"),
    ...(dataRoot ? [resolve(dataRoot, "secrets/llm.json")] : []),
  ];
  for (const p of secretPaths) {
    if (!existsSync(p)) continue;
    const raw = JSON.parse(readFileSync(p, "utf8")) as Partial<LlmConfig> & {
      api_key?: string;
    };
    const apiKey = raw.apiKey ?? raw.api_key ?? fromEnvKey;
    if (!apiKey) continue;
    return {
      provider: raw.provider ?? "deepseek",
      protocol: raw.protocol ?? "openai-compatible",
      baseUrl: raw.baseUrl ?? baseUrl,
      apiKey,
      routerModel: raw.routerModel ?? routerModel,
      workerModel: raw.workerModel ?? workerModel,
      maxTokens: raw.maxTokens ?? DEFAULT_MAX_TOKENS,
    };
  }

  if (!fromEnvKey) return null;
  return {
    provider: "deepseek",
    baseUrl,
    apiKey: fromEnvKey,
    routerModel,
    workerModel,
    maxTokens: DEFAULT_MAX_TOKENS,
  };
}

/** Model discovery and connectivity probes only; Pizza owns agent execution. */
export class LlmClient {
  constructor(
    private readonly config: Pick<
      LlmConfig,
      "provider" | "protocol" | "baseUrl" | "apiKey"
    >,
    private readonly timeoutMs = 120000,
  ) {}

  private async request<T>(path: string, init: RequestInit): Promise<T> {
    const headers: Record<string, string> =
      this.config.protocol === "anthropic"
        ? {
            "x-api-key": this.config.apiKey,
            "anthropic-version": "2023-06-01",
            "Content-Type": "application/json",
          }
        : {
            ...(this.config.apiKey
              ? { Authorization: `Bearer ${this.config.apiKey}` }
              : {}),
            "Content-Type": "application/json",
          };
    const response = await fetch(
      `${this.config.baseUrl.replace(/\/$/, "")}${path}`,
      {
        ...init,
        headers,
        redirect: "error",
        signal: AbortSignal.timeout(this.timeoutMs),
      },
    );
    if (!response.ok)
      throw new Error(
        `LLM provider ${this.config.provider} returned HTTP ${response.status}`,
      );
    return (await response.json()) as T;
  }

  /** Discover model ids with any capability metadata the provider exposes. */
  async modelInfo(): Promise<ModelInfo[]> {
    const data = await this.request<{ data?: unknown[] }>("/models", {
      method: "GET",
    });
    return (data.data ?? [])
      .map(parseModelInfo)
      .filter((info): info is ModelInfo => info !== null);
  }

  async models(): Promise<string[]> {
    return (await this.modelInfo()).map((info) => info.id);
  }

  /**
   * One-shot completion for utility calls (timing analysis, summaries).
   * Not used for agent sessions — those run through Pizza/Pi facades.
   */
  async complete(
    model: string,
    messages: { role: "system" | "user" | "assistant"; content: string }[],
    maxTokens = 2048,
  ): Promise<string> {
    const anthropic = this.config.protocol === "anthropic";
    const data = await this.request<{
      error?: { message?: string; type?: string; code?: string };
      content?: { type?: string; text?: string }[];
      stop_reason?: string;
      usage?: Record<string, unknown>;
      choices?: {
        text?: string;
        finish_reason?: string;
        message?: {
          content?: string | { type?: string; text?: string }[] | null;
          reasoning_content?: string;
        };
      }[];
    }>(anthropic ? "/messages" : "/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model, messages, max_tokens: maxTokens }),
    });
    // Some OpenAI-compatible proxies reply HTTP 200 with an error payload.
    if (data.error) {
      const detail =
        data.error.message ??
        JSON.stringify(data.error).slice(0, 300);
      throw new Error(
        `LLM provider error for model ${model}: ${detail}`,
      );
    }
    let text = "";
    if (anthropic) {
      text = (data.content ?? [])
        .filter((block) => block.type === "text")
        .map((block) => block.text ?? "")
        .join("");
    } else {
      const choice = data.choices?.[0];
      const message = choice?.message;
      if (typeof message?.content === "string") text = message.content;
      else if (Array.isArray(message?.content))
        text = message.content
          .map((part) =>
            typeof part === "string" ? part : (part.text ?? ""),
          )
          .join("");
      else if (typeof choice?.text === "string") text = choice.text;
      // Reasoning models may spend the budget on reasoning_content and return
      // an empty content field; surface whatever the provider produced.
      if (!text.trim() && typeof message?.reasoning_content === "string")
        text = message.reasoning_content;
    }
    if (!text.trim()) {
      const choice = data.choices?.[0];
      const finishReason =
        (anthropic ? data.stop_reason : choice?.finish_reason) ?? "unknown";
      const usage = data.usage ? JSON.stringify(data.usage) : "unknown";
      throw new Error(
        `LLM returned an empty completion (model=${model}, finish_reason=${finishReason}, usage=${usage}, response keys: ${Object.keys(data).join(", ") || "(none)"})`,
      );
    }
    return text;
  }

  async test(model: string): Promise<void> {
    const anthropic = this.config.protocol === "anthropic";
    const tokenParameter =
      !anthropic && new URL(this.config.baseUrl).hostname === "api.openai.com"
        ? "max_completion_tokens"
        : "max_tokens";
    const data = await this.request<{
      content?: unknown[];
      choices?: { message?: unknown }[];
    }>(anthropic ? "/messages" : "/chat/completions", {
      method: "POST",
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: "Reply with OK only." }],
        [tokenParameter]: 32,
      }),
    });
    if (
      anthropic
        ? !Array.isArray(data.content) || !data.content.length
        : !data.choices?.[0]?.message
    )
      throw new Error("LLM returned an empty probe response");
  }
}
