import type { CostPricingConfig, CostPricingEntry } from "../config.js";
import { providerIdFromName } from "../settings/store.js";
import type { JournalEvent } from "../events/bus.js";
import type { Run, Task } from "../types.js";

export interface CostRunStats {
  id: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number;
  /** "real" = provider-reported usage, "estimated" = char heuristic, "missing" = no usage recorded. */
  usageSource: "real" | "estimated" | "missing";
  /** True when outputTokens is absent (provider did not expose completion usage). */
  missingOutput: boolean;
  modelKey: string | null;
  cost: number | null;
  toolCalls: number;
  toolErrors: number;
}

export interface CostTaskStats {
  taskId: string;
  status: string;
  workerId: string;
  modelKey: string | null;
  createdAt: string;
  updatedAt: string;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalTokens: number;
  runCount: number;
  pricedRuns: number;
  estimatedRuns: number;
  missingUsageRuns: number;
  cost: number | null;
  unpricedTokens: number;
  toolCalls: number;
  toolErrors: number;
  peakContextRatio: number;
  peakContextTokens: number;
  contextWindow: number;
  compactedRuns: number;
  runs: CostRunStats[];
}

export interface CostTopConsumer {
  taskId: string;
  workerId: string;
  totalTokens: number;
  cost: number | null;
  share: number;
}

export interface CostChainStats {
  scope: "task" | "trace";
  traceId: string;
  focusTaskId: string;
  taskCount: number;
  runCount: number;
  pricedRuns: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalTokens: number;
  estimatedRuns: number;
  missingUsageRuns: number;
  /** Sum of priced runs only; null when no run matched a configured price. */
  totalCost: number | null;
  currency: string | null;
  /** Tokens from runs without a matching price, excluded from totalCost. */
  unpricedTokens: number;
  toolCalls: number;
  toolErrors: number;
  peakContextRatio: number;
  peakContextTokens: number;
  topConsumers: CostTopConsumer[];
  tasks: CostTaskStats[];
}

export interface CostComputeOptions {
  pricing?: CostPricingConfig;
  /** Fallback model attribution when the task definition does not declare one. */
  defaultProvider?: string | null;
  defaultModel?: string | null;
}

interface ContextUsageSample {
  runId: string;
  estimatedTokens: number;
  contextWindow: number;
  ratio: number;
  real: boolean;
  compacted: boolean;
}

const MAX_TOP_CONSUMERS = 8;

function round(value: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function nonNegativeInt(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
    return null;
  return Math.trunc(value);
}

function parsePayload(payload: unknown): Record<string, unknown> | null {
  let value = payload;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function contextUsageSamples(events: JournalEvent[]): ContextUsageSample[] {
  const samples: ContextUsageSample[] = [];
  for (const event of events) {
    if (event.kind !== "context_usage") continue;
    const payload = parsePayload(event.payload);
    if (!payload || typeof payload.runId !== "string") continue;
    const estimatedTokens = nonNegativeInt(payload.estimatedTokens) ?? 0;
    const contextWindow = nonNegativeInt(payload.contextWindow) ?? 0;
    const ratio =
      typeof payload.ratio === "number" && Number.isFinite(payload.ratio)
        ? Math.max(0, payload.ratio)
        : 0;
    samples.push({
      runId: payload.runId,
      estimatedTokens,
      contextWindow,
      ratio,
      real: payload.real === true,
      compacted: payload.compacted === true,
    });
  }
  return samples;
}

function isToolError(event: JournalEvent): boolean {
  if (event.kind !== "tool_result") return false;
  const payload = parsePayload(event.payload);
  return payload?.isError === true;
}

/**
 * Resolve the most specific configured price for a provider/model pair.
 * Matching order: `provider/model`, `provider/*`, then `*` (case-insensitive).
 */
export function resolvePricing(
  pricing: CostPricingConfig | undefined,
  provider?: string | null,
  model?: string | null,
): CostPricingEntry | null {
  if (!pricing || !pricing.models || Object.keys(pricing.models).length === 0)
    return null;
  const entries = Object.entries(pricing.models);
  const find = (key: string): CostPricingEntry | null => {
    const lower = key.toLowerCase();
    const match = entries.find(([candidate]) => candidate.toLowerCase() === lower);
    return match ? match[1] : null;
  };
  const candidates: string[] = [];
  const providers = [provider, provider ? providerIdFromName(provider) : null]
    .filter((value): value is string => !!value);
  for (const p of providers) {
    if (model) candidates.push(`${p}/${model}`);
  }
  for (const p of providers) candidates.push(`${p}/*`);
  candidates.push("*");
  for (const key of candidates) {
    const entry = find(key);
    if (entry) return entry;
  }
  return null;
}

function runCost(
  inputTokens: number | null,
  outputTokens: number | null,
  entry: CostPricingEntry | null,
): number | null {
  if (!entry) return null;
  const input = (inputTokens ?? 0) / 1_000_000;
  const output = (outputTokens ?? 0) / 1_000_000;
  return round(input * entry.inputPerMillion + output * entry.outputPerMillion, 6);
}

/**
 * Derive deterministic token consumption and (when prices are configured)
 * estimated cost for one Task from its journal and Run records. No LLM is
 * involved; the result is the factual basis for the narrative cost analysis.
 */
export function computeTaskCost(
  task: Task,
  events: JournalEvent[],
  runs: Run[],
  options: CostComputeOptions = {},
): CostTaskStats {
  const samples = contextUsageSamples(events);
  const samplesByRun = new Map<string, ContextUsageSample[]>();
  for (const sample of samples) {
    const list = samplesByRun.get(sample.runId) ?? [];
    list.push(sample);
    samplesByRun.set(sample.runId, list);
  }

  const orderedEvents = [...events].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  let toolCalls = 0;
  let toolErrors = 0;
  for (const event of orderedEvents) {
    if (event.kind === "tool") toolCalls++;
    if (isToolError(event)) toolErrors++;
  }

  const orderedRuns = [...runs]
    .filter((r) => Number.isFinite(Date.parse(r.createdAt)))
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));

  const provider = task.definition?.provider || options.defaultProvider || null;
  const model = task.definition?.model || options.defaultModel || null;
  const modelKey = provider && model ? `${provider}/${model}` : (model ?? provider);
  const entry = resolvePricing(options.pricing, provider, model);

  const runStats: CostRunStats[] = orderedRuns.map((run) => {
    const runSamples = samplesByRun.get(run.id) ?? [];
    const inputTokens = nonNegativeInt(run.inputTokens);
    const outputTokens = nonNegativeInt(run.outputTokens);
    const hasAny = inputTokens !== null || outputTokens !== null;
    const usageSource: CostRunStats["usageSource"] = !hasAny
      ? "missing"
      : runSamples.some((s) => s.real)
        ? "real"
        : "estimated";
    const missingOutput = outputTokens === null;
    return {
      id: run.id,
      status: run.status,
      createdAt: run.createdAt,
      updatedAt: run.updatedAt,
      inputTokens,
      outputTokens,
      totalTokens: (inputTokens ?? 0) + (outputTokens ?? 0),
      usageSource,
      missingOutput,
      modelKey,
      cost: hasAny ? runCost(inputTokens, outputTokens, entry) : null,
      toolCalls: 0,
      toolErrors: 0,
    };
  });

  // Attribute per-Run tool activity by timestamp so tool churn can be correlated
  // with individual Runs in the narrative analysis.
  for (const stats of runStats) {
    const start = Date.parse(stats.createdAt);
    const end = Date.parse(stats.updatedAt);
    for (const event of orderedEvents) {
      const at = Date.parse(event.createdAt);
      if (!Number.isFinite(at) || at < start || at > end) continue;
      if (event.kind === "tool") stats.toolCalls++;
      if (isToolError(event)) stats.toolErrors++;
    }
  }

  const totalInputTokens = runStats.reduce((sum, r) => sum + (r.inputTokens ?? 0), 0);
  const totalOutputTokens = runStats.reduce((sum, r) => sum + (r.outputTokens ?? 0), 0);
  const pricedRuns = runStats.filter((r) => r.cost !== null).length;
  const costs = runStats
    .map((r) => r.cost)
    .filter((value): value is number => value !== null);
  const unpricedTokens = runStats
    .filter((r) => r.cost === null)
    .reduce((sum, r) => sum + r.totalTokens, 0);
  const peak = samples.reduce(
    (best, s) => (s.ratio > best.ratio ? s : best),
    { ratio: 0, estimatedTokens: 0, contextWindow: 0 } as {
      ratio: number;
      estimatedTokens: number;
      contextWindow: number;
    },
  );

  return {
    taskId: task.id,
    status: task.status,
    workerId: task.definition?.id ?? "",
    modelKey,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    totalInputTokens,
    totalOutputTokens,
    totalTokens: totalInputTokens + totalOutputTokens,
    runCount: runStats.length,
    pricedRuns,
    estimatedRuns: runStats.filter((r) => r.usageSource === "estimated").length,
    missingUsageRuns: runStats.filter(
      (r) => r.usageSource === "missing" || r.missingOutput,
    ).length,
    cost: costs.length ? round(costs.reduce((sum, c) => sum + c, 0), 6) : null,
    unpricedTokens,
    toolCalls,
    toolErrors,
    peakContextRatio: round(peak.ratio, 4),
    peakContextTokens: peak.estimatedTokens,
    contextWindow: peak.contextWindow,
    compactedRuns: samples.filter((s) => s.compacted).length,
    runs: runStats,
  };
}

/** Aggregate one or more tasks (a single task or an entire trace chain). */
export function computeChainCost(
  focusTaskId: string,
  traceId: string,
  scope: "task" | "trace",
  tasks: CostTaskStats[],
  pricing?: CostPricingConfig,
): CostChainStats {
  const totalInputTokens = tasks.reduce((sum, t) => sum + t.totalInputTokens, 0);
  const totalOutputTokens = tasks.reduce((sum, t) => sum + t.totalOutputTokens, 0);
  const totalTokens = totalInputTokens + totalOutputTokens;
  const costs = tasks
    .map((t) => t.cost)
    .filter((value): value is number => value !== null);
  const totalCost = costs.length
    ? round(costs.reduce((sum, c) => sum + c, 0), 6)
    : null;
  const topConsumers: CostTopConsumer[] = [...tasks]
    .sort((a, b) => b.totalTokens - a.totalTokens)
    .slice(0, MAX_TOP_CONSUMERS)
    .map((t) => ({
      taskId: t.taskId,
      workerId: t.workerId,
      totalTokens: t.totalTokens,
      cost: t.cost,
      share: totalTokens > 0 ? round((t.totalTokens / totalTokens) * 100, 1) : 0,
    }));

  return {
    scope,
    traceId,
    focusTaskId,
    taskCount: tasks.length,
    runCount: tasks.reduce((sum, t) => sum + t.runCount, 0),
    pricedRuns: tasks.reduce((sum, t) => sum + t.pricedRuns, 0),
    totalInputTokens,
    totalOutputTokens,
    totalTokens,
    estimatedRuns: tasks.reduce((sum, t) => sum + t.estimatedRuns, 0),
    missingUsageRuns: tasks.reduce((sum, t) => sum + t.missingUsageRuns, 0),
    totalCost,
    currency: totalCost === null ? null : (pricing?.currency ?? "USD"),
    unpricedTokens: tasks.reduce((sum, t) => sum + t.unpricedTokens, 0),
    toolCalls: tasks.reduce((sum, t) => sum + t.toolCalls, 0),
    toolErrors: tasks.reduce((sum, t) => sum + t.toolErrors, 0),
    peakContextRatio: round(
      tasks.reduce((max, t) => Math.max(max, t.peakContextRatio), 0),
      4,
    ),
    peakContextTokens: tasks.reduce(
      (max, t) => Math.max(max, t.peakContextTokens),
      0,
    ),
    topConsumers,
    tasks,
  };
}

/** Compact token count for display and prompts (e.g. 12.3k, 1.2M). */
export function formatTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "0";
  if (tokens >= 1_000_000) return `${round(tokens / 1_000_000, 2)}M`;
  if (tokens >= 1_000) return `${round(tokens / 1_000, 1)}k`;
  return String(Math.trunc(tokens));
}

/** Format an estimated cost, or a clear "tokens only" marker when unpriced. */
export function formatCost(cost: number | null, currency: string | null): string {
  if (cost === null) return "仅 token（未配置单价）";
  const digits = cost > 0 && cost < 0.01 ? 6 : 4;
  return `${currency ?? "USD"} ${cost.toFixed(digits)}`;
}
