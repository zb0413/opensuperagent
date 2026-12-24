import { currentClient } from "../client.js";
import { newId, nowIso } from "../../ids.js";

export interface TaskTimingAnalysis {
  id: string;
  taskId: string;
  traceId: string;
  /** "task" for a single task, "trace" for the whole chain. */
  scope: "task" | "trace";
  /** Model id that produced the analysis. */
  model: string;
  /** Deterministic timing statistics (JSON-encoded). */
  stats: string;
  /** LLM narrative analysis (markdown). */
  analysis: string;
  createdAt: string;
}

function mapAnalysis(r: {
  id: string;
  taskId: string;
  traceId: string;
  scope: string;
  model: string;
  stats: string;
  analysis: string;
  createdAt: string;
}): TaskTimingAnalysis {
  return {
    id: r.id,
    taskId: r.taskId,
    traceId: r.traceId,
    scope: r.scope === "trace" ? "trace" : "task",
    model: r.model,
    stats: r.stats,
    analysis: r.analysis,
    createdAt: r.createdAt,
  };
}

export class TaskTimingAnalysisRepo {
  async insert(input: {
    taskId: string;
    traceId: string;
    scope: "task" | "trace";
    model: string;
    stats: string;
    analysis: string;
  }): Promise<TaskTimingAnalysis> {
    const id = newId("ta");
    const createdAt = nowIso();
    await currentClient().taskTimingAnalysis.create({
      data: {
        id,
        taskId: input.taskId,
        traceId: input.traceId,
        scope: input.scope,
        model: input.model,
        stats: input.stats,
        analysis: input.analysis,
        createdAt,
      },
    });
    return { id, ...input, createdAt };
  }

  async listByTask(taskId: string, limit = 20): Promise<TaskTimingAnalysis[]> {
    const rows = await currentClient().taskTimingAnalysis.findMany({
      where: { taskId },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
    return rows.map(mapAnalysis);
  }

  async get(id: string): Promise<TaskTimingAnalysis | null> {
    const r = await currentClient().taskTimingAnalysis.findUnique({
      where: { id },
    });
    return r ? mapAnalysis(r) : null;
  }
}
