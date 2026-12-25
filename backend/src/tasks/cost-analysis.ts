import type { CostPricingConfig } from "../config.js";
import type { EventBus, JournalEvent } from "../events/bus.js";
import { HttpError } from "../channels/http.js";
import { LlmClient } from "../llm/client.js";
import type { SettingsStore } from "../settings/store.js";
import type { Store } from "../storage/index.js";
import type { TaskCostAnalysis } from "../storage/repos/task-cost-analyses.js";
import {
  computeChainCost,
  computeTaskCost,
  formatCost,
  formatTokens,
  type CostChainStats,
} from "./cost.js";

const MAX_TRACE_TASKS = 30;
const EVENTS_PER_TASK = 200;
const MAX_EVENT_LINES = 60;
const ANALYSIS_TIMEOUT_MS = 120_000;
// Reasoning models (e.g. iPathCore) spend budget on reasoning before content;
// a small cap yields an empty content field, so allow a generous budget.
const ANALYSIS_MAX_TOKENS = 8192;

export interface CostAnalysisDeps {
  store: Store;
  events: EventBus;
  settings: SettingsStore;
  /** Optional unit prices from config.cost_pricing; absent means tokens-only. */
  pricing?: CostPricingConfig;
}

const SYSTEM_PROMPT = [
  "你是 OpenSuperAgent 的任务成本分析专家。",
  "根据提供的确定性 token 统计（由系统从 Run 记录与 context_usage 事件精确汇总）和精简执行日志，分析 token 为何消耗这么多，并给出可落地的降本优化建议。",
  "要求：",
  "1. 只基于给定事实推理，严禁编造 token 数、费用或单价；引用数字时以 stats 中的数值为准。",
  "2. 明确统计口径：Run.inputTokens 可能来自字符估算，outputTokens 可能为 null（上游未暴露用量），费用只在命中配置单价时估算且可能只覆盖部分 Run；若存在 estimatedRuns、missingUsageRuns 或 unpricedTokens，必须指出结论的局限。",
  "3. 用中文输出简洁的 Markdown，包含：总览（输入/输出/总 token、估算费用与统计口径）、主要消耗来源（按 token 排序，指出具体任务/Run、工具调用冗余、上下文膨胀或重复推理）、优化建议（按收益从高到低，给出具体动作和预期收益，如提示词与上下文裁剪、工具结果治理与缓存、模型路由降级、max_calls 预算、复用历史产物等）。",
  "4. 控制在 800 字以内，不要输出表格式原始数据。",
].join("\n");

function eventLines(events: JournalEvent[]): string[] {
  return [...events]
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
    .slice(0, MAX_EVENT_LINES)
    .map((event) => {
      const summary = event.summary.replace(/\s+/g, " ").slice(0, 140);
      return `- ${event.createdAt} [${event.kind}] ${summary}`;
    });
}

/** One-shot LLM analysis of a Task (or its trace chain), persisted for history. */
export class CostAnalysisService {
  constructor(private readonly deps: CostAnalysisDeps) {}

  async analyze(taskId: string, includeTrace = false): Promise<TaskCostAnalysis> {
    const { store, events, settings, pricing } = this.deps;
    const task = await store.tasks.get(taskId);
    if (!task) throw new HttpError(404, "Task not found");

    const traceId = task.traceId || task.id;
    const targetTasks = includeTrace
      ? (await store.tasks.listByTraceId(traceId)).slice(0, MAX_TRACE_TASKS)
      : [task];
    const tasksInScope = targetTasks.some((t) => t.id === taskId)
      ? targetTasks
      : [task, ...targetTasks].slice(0, MAX_TRACE_TASKS);

    // Run records do not store the model name; infer a default route for
    // pricing lookup when the worker definition does not declare one.
    let defaultProvider: string | null = null;
    let defaultModel: string | null = null;
    try {
      const route = settings.resolve("worker");
      defaultProvider = route.provider;
      defaultModel = route.workerModel;
    } catch {
      // Settings may be unconfigured; pricing lookup will simply fall back to
      // explicit task definitions or wildcards.
    }

    const taskStats = [];
    const journalLines: string[] = [];
    for (const entry of tasksInScope) {
      const [entryEvents, session] = await Promise.all([
        events.list(entry.id, EVENTS_PER_TASK),
        store.sessions.getByOwner(entry.id),
      ]);
      const runs = session ? await store.runs.listBySession(session.id) : [];
      taskStats.push(
        computeTaskCost(entry, entryEvents, runs, {
          pricing,
          defaultProvider,
          defaultModel,
        }),
      );
      journalLines.push(`### ${entry.id} (${entry.definition?.id ?? "?"})`);
      journalLines.push(...eventLines(entryEvents));
    }
    const stats: CostChainStats = computeChainCost(
      task.id,
      traceId,
      includeTrace ? "trace" : "task",
      taskStats,
      pricing,
    );

    const route = settings.resolve("analysis");
    const model = route.routerModel;
    const client = new LlmClient(
      {
        provider: route.provider,
        protocol: route.protocol,
        baseUrl: route.baseUrl,
        apiKey: route.apiKey,
      },
      ANALYSIS_TIMEOUT_MS,
    );
    const topConsumers = stats.topConsumers
      .map(
        (c) =>
          `- ${c.taskId} (${c.workerId}): ${formatTokens(c.totalTokens)} tokens (${c.share}%), cost=${formatCost(c.cost, stats.currency)}`,
      )
      .join("\n");
    const prompt = [
      `## 确定性 token 统计（scope=${stats.scope}，trace=${traceId}）`,
      `总 token：${formatTokens(stats.totalTokens)}（输入 ${formatTokens(stats.totalInputTokens)} / 输出 ${formatTokens(stats.totalOutputTokens)}）`,
      `估算费用：${formatCost(stats.totalCost, stats.currency)}`,
      `Run 数量：${stats.runCount}（命中单价 ${stats.pricedRuns}；字符估算 ${stats.estimatedRuns}；缺失/部分缺失用量 ${stats.missingUsageRuns}；未计价 token ${formatTokens(stats.unpricedTokens)}）`,
      `工具调用：${stats.toolCalls}（错误 ${stats.toolErrors}）；上下文峰值占比：${(stats.peakContextRatio * 100).toFixed(0)}%（${formatTokens(stats.peakContextTokens)} tokens）`,
      "### 消耗最高的任务",
      topConsumers || "- (无)",
      "```json",
      JSON.stringify(stats, null, 2).slice(0, 24000),
      "```",
      "## 精简执行日志",
      journalLines.join("\n").slice(0, 12000),
    ].join("\n");

    let analysis: string;
    try {
      analysis = await client.complete(
        model,
        [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: prompt },
        ],
        ANALYSIS_MAX_TOKENS,
      );
    } catch (error) {
      throw new HttpError(
        502,
        `Cost analysis model call failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    return store.taskCostAnalyses.insert({
      taskId: task.id,
      traceId,
      scope: includeTrace ? "trace" : "task",
      model: `${route.provider}/${model}`,
      stats: JSON.stringify(stats),
      analysis,
    });
  }
}
