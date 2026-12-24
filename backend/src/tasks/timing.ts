import type { JournalEvent } from "../events/bus.js";
import type { Run, Task } from "../types.js";

export interface TimingGap {
  from: string;
  to: string;
  seconds: number;
  beforeKind: string;
  afterKind: string;
  classification: "model_wait" | "human_wait" | "dispatch_or_other";
}

export interface TimingRunStats {
  id: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  seconds: number;
  inputTokens: number | null;
  outputTokens: number | null;
  toolCalls: number;
  toolErrors: number;
  modelWaitSeconds: number;
  longestModelWaitSeconds: number;
}

export interface TimingTaskStats {
  taskId: string;
  status: string;
  workerId: string;
  createdAt: string;
  updatedAt: string;
  totalSeconds: number;
  runSeconds: number;
  nonRunSeconds: number;
  humanWaitSeconds: number;
  modelWaitSeconds: number;
  toolCalls: number;
  toolErrors: number;
  toolBreakdown: Record<string, number>;
  runs: TimingRunStats[];
  biggestGaps: TimingGap[];
}

export interface TimingChainStats {
  scope: "task" | "trace";
  traceId: string;
  focusTaskId: string;
  taskCount: number;
  /** Wall-clock span from the earliest task creation to the latest update. */
  totalSeconds: number;
  /** Sum of each task's own wall-clock duration (can exceed totalSeconds when parallel). */
  sumTaskSeconds: number;
  modelWaitSeconds: number;
  humanWaitSeconds: number;
  nonRunSeconds: number;
  toolCalls: number;
  toolErrors: number;
  tasks: TimingTaskStats[];
}

const GAP_MIN_SECONDS = 3;
const MAX_GAPS = 8;

function ts(value: string): number {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : NaN;
}

function secondsBetween(from: string, to: string): number {
  const a = ts(from);
  const b = ts(to);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) return 0;
  return Math.round(((b - a) / 1000) * 100) / 100;
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

function classifiesAsModelWait(prev: JournalEvent, next: JournalEvent): boolean {
  return (
    (prev.kind === "prompt" ||
      prev.kind === "tool_result" ||
      prev.kind === "assistant") &&
    (next.kind === "tool" ||
      next.kind === "assistant" ||
      next.kind === "handoff" ||
      next.kind === "context_usage")
  );
}

/**
 * Derive deterministic timing statistics for one Task from its journal and Run
 * records. No LLM is involved; the result is also the factual basis for the
 * narrative analysis and can be rendered directly in the UI.
 */
export function computeTaskTiming(
  task: Task,
  events: JournalEvent[],
  runs: Run[],
): TimingTaskStats {
  const ordered = [...events]
    .filter((e) => Number.isFinite(ts(e.createdAt)))
    .sort((a, b) => ts(a.createdAt) - ts(b.createdAt) || a.id.localeCompare(b.id));
  const orderedRuns = [...runs]
    .filter((r) => Number.isFinite(ts(r.createdAt)))
    .sort((a, b) => ts(a.createdAt) - ts(b.createdAt));

  const toolBreakdown: Record<string, number> = {};
  let toolCalls = 0;
  let toolErrors = 0;
  for (const event of ordered) {
    if (event.kind === "tool") {
      toolCalls++;
      const name = event.summary.split(/\s/)[0]?.trim() || "tool";
      toolBreakdown[name] = (toolBreakdown[name] ?? 0) + 1;
    }
    if (event.kind === "tool_result") {
      let payload: unknown = event.payload;
      if (typeof payload === "string") {
        try {
          payload = JSON.parse(payload);
        } catch {
          payload = undefined;
        }
      }
      if (
        payload &&
        typeof payload === "object" &&
        (payload as { isError?: unknown }).isError === true
      )
        toolErrors++;
    }
  }

  const gaps: TimingGap[] = [];
  for (let i = 1; i < ordered.length; i++) {
    const prev = ordered[i - 1]!;
    const next = ordered[i]!;
    const seconds = secondsBetween(prev.createdAt, next.createdAt);
    if (seconds < GAP_MIN_SECONDS) continue;
    const classification: TimingGap["classification"] =
      next.kind === "answers.submitted"
        ? "human_wait"
        : classifiesAsModelWait(prev, next)
          ? "model_wait"
          : "dispatch_or_other";
    gaps.push({
      from: prev.createdAt,
      to: next.createdAt,
      seconds,
      beforeKind: prev.kind,
      afterKind: next.kind,
      classification,
    });
  }

  const withinRun = (iso: string): boolean => {
    const t = ts(iso);
    return orderedRuns.some((r) => {
      const start = ts(r.createdAt);
      const end = ts(r.updatedAt);
      return Number.isFinite(start) && Number.isFinite(end) && t >= start && t <= end;
    });
  };

  const runStats: TimingRunStats[] = orderedRuns.map((run) => {
    const runStart = ts(run.createdAt);
    const runEnd = ts(run.updatedAt);
    const runGaps = gaps.filter((gap) => {
      const gStart = ts(gap.from);
      const gEnd = ts(gap.to);
      return (
        Number.isFinite(gStart) &&
        Number.isFinite(gEnd) &&
        gStart >= runStart &&
        gEnd <= runEnd &&
        gap.classification === "model_wait"
      );
    });
    return {
      id: run.id,
      status: run.status,
      createdAt: run.createdAt,
      updatedAt: run.updatedAt,
      seconds: secondsBetween(run.createdAt, run.updatedAt),
      inputTokens: run.inputTokens,
      outputTokens: run.outputTokens,
      toolCalls: ordered.filter(
        (e) =>
          e.kind === "tool" &&
          ts(e.createdAt) >= runStart &&
          ts(e.createdAt) <= runEnd,
      ).length,
      toolErrors: ordered.filter(
        (e) =>
          e.kind === "tool_result" &&
          ts(e.createdAt) >= runStart &&
          ts(e.createdAt) <= runEnd &&
          (() => {
            let payload: unknown = e.payload;
            if (typeof payload === "string") {
              try {
                payload = JSON.parse(payload);
              } catch {
                return false;
              }
            }
            return (
              !!payload &&
              typeof payload === "object" &&
              (payload as { isError?: unknown }).isError === true
            );
          })(),
      ).length,
      modelWaitSeconds: round(runGaps.reduce((sum, g) => sum + g.seconds, 0)),
      longestModelWaitSeconds: round(
        runGaps.reduce((max, g) => Math.max(max, g.seconds), 0),
      ),
    };
  });

  const modelWaitSeconds = round(
    gaps
      .filter((gap) => gap.classification === "model_wait" && withinRun(gap.from))
      .reduce((sum, gap) => sum + gap.seconds, 0),
  );

  // Human wait is the interval between the last event of a run and the moment
  // answers are submitted on the waiting page (or a resumed trigger arrives).
  let humanWaitSeconds = 0;
  for (let i = 0; i < ordered.length; i++) {
    const event = ordered[i]!;
    if (event.kind !== "answers.submitted") continue;
    let lastCompletion: JournalEvent | undefined;
    for (let j = i - 1; j >= 0; j--) {
      if (ordered[j]!.kind === "run_completed") {
        lastCompletion = ordered[j];
        break;
      }
    }
    humanWaitSeconds += secondsBetween(
      lastCompletion?.createdAt ?? task.createdAt,
      event.createdAt,
    );
  }
  humanWaitSeconds = round(humanWaitSeconds);

  const totalSeconds = secondsBetween(task.createdAt, task.updatedAt);
  const runSeconds = round(runStats.reduce((sum, r) => sum + r.seconds, 0));
  const biggestGaps = [...gaps]
    .sort((a, b) => b.seconds - a.seconds)
    .slice(0, MAX_GAPS);

  return {
    taskId: task.id,
    status: task.status,
    workerId: task.definition?.id ?? "",
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    totalSeconds,
    runSeconds,
    nonRunSeconds: round(Math.max(0, totalSeconds - runSeconds)),
    humanWaitSeconds,
    modelWaitSeconds,
    toolCalls,
    toolErrors,
    toolBreakdown,
    runs: runStats,
    biggestGaps,
  };
}

/** Aggregate one or more tasks (a single task or an entire trace chain). */
export function computeChainTiming(
  focusTaskId: string,
  traceId: string,
  scope: "task" | "trace",
  tasks: TimingTaskStats[],
): TimingChainStats {
  const starts = tasks.map((t) => ts(t.createdAt)).filter(Number.isFinite);
  const ends = tasks.map((t) => ts(t.updatedAt)).filter(Number.isFinite);
  const totalSeconds =
    starts.length && ends.length
      ? round((Math.max(...ends) - Math.min(...starts)) / 1000)
      : 0;
  return {
    scope,
    traceId,
    focusTaskId,
    taskCount: tasks.length,
    totalSeconds,
    sumTaskSeconds: round(tasks.reduce((sum, t) => sum + t.totalSeconds, 0)),
    modelWaitSeconds: round(
      tasks.reduce((sum, t) => sum + t.modelWaitSeconds, 0),
    ),
    humanWaitSeconds: round(
      tasks.reduce((sum, t) => sum + t.humanWaitSeconds, 0),
    ),
    nonRunSeconds: round(tasks.reduce((sum, t) => sum + t.nonRunSeconds, 0)),
    toolCalls: tasks.reduce((sum, t) => sum + t.toolCalls, 0),
    toolErrors: tasks.reduce((sum, t) => sum + t.toolErrors, 0),
    tasks,
  };
}

/** Format seconds as a compact human-readable duration (e.g. 27h25m37s). */
export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0s";
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h) return `${h}h${String(m).padStart(2, "0")}m${String(s).padStart(2, "0")}s`;
  if (m) return `${m}m${String(s).padStart(2, "0")}s`;
  return `${s}s`;
}
