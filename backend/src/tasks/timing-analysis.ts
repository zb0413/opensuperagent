import type { EventBus, JournalEvent } from "../events/bus.js";
import type { Store } from "../storage/index.js";
import type { TaskTimingAnalysis } from "../storage/repos/task-timing-analyses.js";
import type { SettingsStore } from "../settings/store.js";
import { LlmClient } from "../llm/client.js";
import { HttpError } from "../channels/http.js";
import {
  computeChainTiming,
  computeTaskTiming,
  formatDuration,
  type TimingChainStats,
} from "./timing.js";

const MAX_TRACE_TASKS = 30;
const EVENTS_PER_TASK = 200;
const MAX_EVENT_LINES = 60;
const ANALYSIS_TIMEOUT_MS = 120_000;
// Reasoning models (e.g. iPathCore) spend budget on reasoning before content;
// a small cap yields an empty content field, so allow a generous budget.
const ANALYSIS_MAX_TOKENS = 8192;

export interface TimingAnalysisDeps {
  store: Store;
  events: EventBus;
  settings: SettingsStore;
}

const SYSTEM_PROMPT = [
  "你是 OpenSuperAgent 的任务性能分析专家。",
  "根据提供的确定性耗时统计（时间戳与间隔由系统精确计算）和精简执行日志，分析任务为何耗时这么久，并给出可落地的优化建议。",
  "要求：",
  "1. 只基于给定事实推理，严禁编造统计数字；引用数字时以 stats 中的秒数换算为准。",
  "2. 用中文输出简洁的 Markdown，包含：总览（总时长与各大阶段占比）、主要瓶颈（按耗时排序，区分「等待人工/外部」「模型推理慢」「工具调用冗余/失败」「上游失败传导」）、优化建议（按收益从高到低，给出具体动作和预期收益）。",
  "3. 若等待人工占主导，明确指出优化模型速度意义有限，应优先处理等待链路；若模型推理占主导，指出具体哪几次调用最慢及可能的模型/提示词/上下文原因。",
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
export class TimingAnalysisService {
  constructor(private readonly deps: TimingAnalysisDeps) {}

  async analyze(taskId: string, includeTrace = false): Promise<TaskTimingAnalysis> {
    const { store, events, settings } = this.deps;
    const task = await store.tasks.get(taskId);
    if (!task) throw new HttpError(404, "Task not found");

    const traceId = task.traceId || task.id;
    const targetTasks = includeTrace
      ? (await store.tasks.listByTraceId(traceId)).slice(0, MAX_TRACE_TASKS)
      : [task];
    const tasksInScope = targetTasks.some((t) => t.id === taskId)
      ? targetTasks
      : [task, ...targetTasks].slice(0, MAX_TRACE_TASKS);

    const taskStats = [];
    const journalLines: string[] = [];
    for (const entry of tasksInScope) {
      const [entryEvents, session] = await Promise.all([
        events.list(entry.id, EVENTS_PER_TASK),
        store.sessions.getByOwner(entry.id),
      ]);
      const runs = session ? await store.runs.listBySession(session.id) : [];
      taskStats.push(computeTaskTiming(entry, entryEvents, runs));
      journalLines.push(`### ${entry.id} (${entry.definition?.id ?? "?"})`);
      journalLines.push(...eventLines(entryEvents));
    }
    const stats: TimingChainStats = computeChainTiming(
      task.id,
      traceId,
      includeTrace ? "trace" : "task",
      taskStats,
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
    const prompt = [
      `## 确定性耗时统计（scope=${stats.scope}，trace=${traceId}）`,
      "总跨度：" + formatDuration(stats.totalSeconds) + `（${stats.totalSeconds}s）`,
      "各任务耗时总和：" + formatDuration(stats.sumTaskSeconds),
      "模型推理等待合计：" + formatDuration(stats.modelWaitSeconds),
      "人工/外部等待合计：" + formatDuration(stats.humanWaitSeconds),
      "非 Run 空档合计：" + formatDuration(stats.nonRunSeconds),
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
        `Timing analysis model call failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    return store.taskTimingAnalyses.insert({
      taskId: task.id,
      traceId,
      scope: includeTrace ? "trace" : "task",
      model: `${route.provider}/${model}`,
      stats: JSON.stringify(stats),
      analysis,
    });
  }
}
