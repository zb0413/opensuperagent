import { currentClient } from "../client.js";
import type { Prisma } from "../../generated/prisma-sqlite/index.js";
import type {
  SubscriptionRole,
  Task,
  TaskAnswer,
  TaskQuestion,
  TaskResult,
  TaskStatus,
  WorkerDefinitionSpec,
} from "../../types.js";
import type { ThreadRepo } from "./threads.js";
import { newId, nowIso } from "../../ids.js";
import { isReservation } from "../../tasks/reservation.js";

function mapTask(r: {
  id: string;
  ownerId: string;
  objective: string;
  definition: string;
  originTriggerId: string;
  workspacePath: string;
  branch: string | null;
  status: string;
  result: string | null;
  sourceTaskId?: string | null;
  parentTaskId?: string | null;
  traceId?: string | null;
  handoffTriggerId?: string | null;
  createdAt: string;
  updatedAt: string;
}): Task {
  return {
    id: r.id,
    ownerId: r.ownerId,
    objective: r.objective,
    definition: JSON.parse(r.definition) as WorkerDefinitionSpec,
    originTriggerId: r.originTriggerId,
    workspacePath: r.workspacePath,
    branch: r.branch,
    status: r.status as TaskStatus,
    result: r.result ? (JSON.parse(r.result) as TaskResult) : null,
    sourceTaskId: r.sourceTaskId ?? null,
    parentTaskId: r.parentTaskId ?? null,
    traceId: r.traceId ?? r.id,
    handoffTriggerId: r.handoffTriggerId ?? null,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

const OPEN_STATUSES: TaskStatus[] = ["pending", "active", "waiting"];

export interface TaskQueryFilter {
  statuses?: TaskStatus[];
  q?: string;
  originTriggerIds?: string[];
  worker?: string;
  offset: number;
  limit: number;
  /** PostgreSQL needs an explicit mode; SQLite's contains is case-insensitive for ASCII. */
  caseInsensitive?: boolean;
}

export interface TaskQueryPage {
  tasks: Task[];
  total: number;
}

export class TaskRepo {
  constructor(private readonly threads?: ThreadRepo) {}

  async get(id: string): Promise<Task | null> {
    const r = await currentClient().task.findUnique({ where: { id } });
    return r ? mapTask(r) : null;
  }

  async insert(input: {
    ownerId: string;
    objective: string;
    definition: WorkerDefinitionSpec;
    originTriggerId: string;
    workspacePath: string;
    branch?: string | null;
    status?: TaskStatus;
    sourceTaskId?: string | null;
    parentTaskId?: string | null;
    traceId?: string;
    handoffTriggerId?: string | null;
  }): Promise<Task> {
    const id = newId("task");
    const now = nowIso();
    const status = input.status ?? "pending";
    const traceId = input.traceId ?? id;
    await currentClient().task.create({
      data: {
        id,
        ownerId: input.ownerId,
        objective: input.objective,
        definition: JSON.stringify(input.definition),
        originTriggerId: input.originTriggerId,
        workspacePath: input.workspacePath,
        branch: input.branch ?? null,
        status,
        sourceTaskId: input.sourceTaskId ?? null,
        parentTaskId: input.parentTaskId ?? null,
        traceId,
        handoffTriggerId: input.handoffTriggerId ?? null,
        createdAt: now,
        updatedAt: now,
      },
    });
    return {
      id,
      ownerId: input.ownerId,
      objective: input.objective,
      definition: input.definition,
      originTriggerId: input.originTriggerId,
      workspacePath: input.workspacePath,
      branch: input.branch ?? null,
      status,
      result: null,
      sourceTaskId: input.sourceTaskId ?? null,
      parentTaskId: input.parentTaskId ?? null,
      traceId,
      handoffTriggerId: input.handoffTriggerId ?? null,
      createdAt: now,
      updatedAt: now,
    };
  }

  async transition(id: string, from: TaskStatus, to: TaskStatus): Promise<boolean> {
    const result = await currentClient().task.updateMany({
      where: { id, status: from },
      data: { status: to, updatedAt: nowIso() },
    });
    return result.count > 0;
  }

  async retry(id: string): Promise<boolean> {
    const result = await currentClient().task.updateMany({
      where: { id, status: "failed" },
      data: { status: "pending", result: null, updatedAt: nowIso() },
    });
    return result.count > 0;
  }

  async complete(
    id: string,
    from: TaskStatus[],
    to: TaskStatus,
    result: TaskResult,
  ): Promise<boolean> {
    const res = await currentClient().task.updateMany({
      where: { id, status: { in: from } },
      data: { status: to, result: JSON.stringify(result), updatedAt: nowIso() },
    });
    return res.count > 0;
  }

  /** Persist structured answers and the requirement text they produce. */
  async saveAnswers(
    id: string,
    answers: TaskAnswer[],
    objective: string,
  ): Promise<Task | null> {
    const task = await this.get(id);
    if (!task || task.status !== "waiting" || !task.result) return null;
    const result: TaskResult = { ...task.result, answers };
    const res = await currentClient().task.updateMany({
      where: { id, status: "waiting" },
      data: { objective, result: JSON.stringify(result), updatedAt: nowIso() },
    });
    return res.count > 0 ? { ...task, objective, result } : null;
  }

  /** Atomically record answers, normalize questions, and resume the original Task. */
  async saveAnswersAndResume(
    id: string,
    answers: TaskAnswer[],
    objective: string,
    questions: TaskQuestion[],
  ): Promise<Task | null> {
    const task = await this.get(id);
    if (!task || task.status !== "waiting" || !task.result) return null;
    const result: TaskResult = { ...task.result, questions, answers };
    const res = await currentClient().task.updateMany({
      where: { id, status: "waiting" },
      data: {
        objective,
        result: JSON.stringify(result),
        status: "active",
        updatedAt: nowIso(),
      },
    });
    return res.count > 0
      ? { ...task, objective, result, status: "active" }
      : null;
  }

  async list(filter?: { status?: TaskStatus }): Promise<Task[]> {
    const rows = await currentClient().task.findMany({
      where: filter?.status ? { status: filter.status } : undefined,
      orderBy: { createdAt: "desc" },
    });
    return rows.map(mapTask);
  }

  async listOpen(): Promise<Task[]> {
    const rows = await currentClient().task.findMany({
      where: { status: { in: OPEN_STATUSES } },
      orderBy: { createdAt: "asc" },
    });
    return rows.map(mapTask);
  }

  /** Open tasks the Router may treat as dispatch targets (reservations excluded). */
  async listRoutableOpen(): Promise<Task[]> {
    const rows = await currentClient().task.findMany({
      where: {
        status: { in: OPEN_STATUSES },
        workspacePath: { not: "pending" },
      },
      orderBy: { createdAt: "asc" },
    });
    return rows.map(mapTask);
  }

  /** All tasks in one handoff trace chain, ordered oldest first. */
  async listByTraceId(traceId: string): Promise<Task[]> {
    const rows = await currentClient().task.findMany({
      where: { traceId },
      orderBy: { createdAt: "asc" },
    });
    return rows.map(mapTask);
  }

  /** All tasks oldest first; deterministic ordering for graph layout. */
  async listAll(): Promise<Task[]> {
    const rows = await currentClient().task.findMany({
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    return rows.map(mapTask);
  }

  /** Server-side filtered page; search covers id and objective. */
  async query(filter: TaskQueryFilter): Promise<TaskQueryPage> {
    const where: Prisma.TaskWhereInput = {};
    if (filter.statuses?.length) where.status = { in: filter.statuses };
    if (filter.originTriggerIds)
      where.originTriggerId = { in: filter.originTriggerIds };
    const q = filter.q?.trim();
    if (q) {
      const match = (value: string): Prisma.StringFilter<"Task"> =>
        filter.caseInsensitive
          ? ({ contains: value, mode: "insensitive" } as Prisma.StringFilter<"Task">)
          : { contains: value };
      where.OR = [{ id: match(q) }, { objective: match(q) }];
    }
    if (filter.worker) {
      // Definition is stored as compact JSON via JSON.stringify().
      const id = filter.worker.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
      where.definition = { contains: `"id":"${id}"` };
    }
    const [rows, total] = await Promise.all([
      currentClient().task.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: filter.offset,
        take: filter.limit,
      }),
      currentClient().task.count({ where }),
    ]);
    return { tasks: rows.map(mapTask), total };
  }

  async countActive(): Promise<number> {
    return currentClient().task.count({
      where: { status: { in: ["pending", "active"] } },
    });
  }

  async addSubscription(
    taskId: string,
    threadId: string,
    requestedRole?: SubscriptionRole,
  ): Promise<SubscriptionRole> {
    await this.threads?.ensure({
      id: threadId,
      source: "system",
      externalKey: threadId,
    });
    const existing = await currentClient().subscription.findUnique({
      where: { taskId_threadId: { taskId, threadId } },
    });
    if (existing) {
      if (requestedRole === "executor" && existing.role !== "executor") {
        await currentClient().subscription.update({
          where: { taskId_threadId: { taskId, threadId } },
          data: { role: "executor" },
        });
        await this.threads?.claimOwner(threadId, taskId);
        return "executor";
      }
      return existing.role as SubscriptionRole;
    }

    const hasExecutor = await currentClient().subscription.findFirst({
      where: {
        threadId,
        role: "executor",
        task: { status: { in: OPEN_STATUSES } },
      },
    });
    const role: SubscriptionRole =
      requestedRole ?? (hasExecutor ? "observer" : "executor");
    await currentClient().subscription.create({
      data: { taskId, threadId, role, cursorSeq: 0 },
    });
    if (role === "executor") await this.threads?.claimOwner(threadId, taskId);
    return role;
  }

  async isExecutor(taskId: string): Promise<boolean> {
    const count = await currentClient().subscription.count({
      where: { taskId, role: "executor" },
    });
    return count > 0;
  }

  async hasSubscription(taskId: string): Promise<boolean> {
    const count = await currentClient().subscription.count({ where: { taskId } });
    return count > 0;
  }

  async advanceCursor(taskId: string, threadId: string, seq: number): Promise<void> {
    await currentClient().subscription.updateMany({
      where: { taskId, threadId, cursorSeq: { lt: seq } },
      data: { cursorSeq: seq },
    });
  }

  async findOpenByThread(threadId: string): Promise<Task[]> {
    return this.findOpenByRole(threadId, "executor");
  }

  async findOpenObserversByThread(threadId: string): Promise<Task[]> {
    return this.findOpenByRole(threadId, "observer");
  }

  private async findOpenByRole(
    threadId: string,
    role: SubscriptionRole,
  ): Promise<Task[]> {
    const rows = await currentClient().task.findMany({
      where: {
        status: { in: OPEN_STATUSES },
        subscriptions: { some: { threadId, role } },
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    return rows.map(mapTask);
  }

  async updateWorkspacePath(
    id: string,
    path: string,
    branch?: string | null,
  ): Promise<void> {
    await currentClient().task.update({
      where: { id },
      data: {
        workspacePath: path,
        ...(branch === undefined ? {} : { branch }),
        updatedAt: nowIso(),
      },
    });
  }

  async findTaskForTrigger(triggerId: string): Promise<Task | null> {
    const items = await currentClient().inbox.findMany({ where: { triggerId } });
    for (const item of items) {
      const r = await currentClient().task.findUnique({ where: { id: item.target } });
      if (!r) continue;
      const task = mapTask(r);
      if (!isReservation(task)) return task;
    }
    return null;
  }

  /** A goal-ingress Task that the Router has not adopted/initialized yet. */
  async findReservationByTrigger(triggerId: string): Promise<Task | null> {
    const r = await currentClient().task.findFirst({
      where: {
        originTriggerId: triggerId,
        status: "pending",
        workspacePath: "pending",
      },
      orderBy: { createdAt: "asc" },
    });
    return r ? mapTask(r) : null;
  }

  /** Apply the Router-selected definition and lineage to a reserved Task. */
  async adoptReservation(
    id: string,
    patch: {
      definition: WorkerDefinitionSpec;
      objective: string;
      sourceTaskId?: string | null;
      parentTaskId?: string | null;
      traceId?: string;
      handoffTriggerId?: string | null;
    },
  ): Promise<boolean> {
    const res = await currentClient().task.updateMany({
      where: { id, status: "pending", workspacePath: "pending" },
      data: {
        definition: JSON.stringify(patch.definition),
        objective: patch.objective,
        sourceTaskId: patch.sourceTaskId ?? null,
        parentTaskId: patch.parentTaskId ?? null,
        traceId: patch.traceId ?? id,
        handoffTriggerId: patch.handoffTriggerId ?? null,
        updatedAt: nowIso(),
      },
    });
    return res.count > 0;
  }

  /** Cancel reservations the Router finished without dispatching any input. */
  async cancelIdleReservations(triggerIds: string[]): Promise<number> {
    if (triggerIds.length === 0) return 0;
    const rows = await currentClient().task.findMany({
      where: {
        originTriggerId: { in: triggerIds },
        status: "pending",
        workspacePath: "pending",
      },
      select: { id: true },
    });
    let cancelled = 0;
    for (const row of rows) {
      const pending = await currentClient().inbox.count({
        where: { target: row.id, status: "pending" },
      });
      if (pending > 0) continue;
      const res = await currentClient().task.updateMany({
        where: { id: row.id, status: "pending", workspacePath: "pending" },
        data: { status: "cancelled", updatedAt: nowIso() },
      });
      cancelled += res.count;
    }
    return cancelled;
  }

  /** All still-uninitialized reservations, optionally limited to triggers. */
  async listReservations(triggerIds?: string[]): Promise<Task[]> {
    const rows = await currentClient().task.findMany({
      where: {
        workspacePath: "pending",
        ...(triggerIds ? { originTriggerId: { in: triggerIds } } : {}),
        status: { in: ["pending", "cancelled"] },
      },
      orderBy: { createdAt: "asc" },
    });
    return rows.map(mapTask).filter(isReservation);
  }

  /** Reopen a cancelled reservation so it can be adopted again. */
  async reopenReservation(id: string): Promise<boolean> {
    const res = await currentClient().task.updateMany({
      where: { id, status: "cancelled", workspacePath: "pending" },
      data: { status: "pending", result: null, updatedAt: nowIso() },
    });
    return res.count > 0;
  }

  /** Pending inbox items addressed to a task. */
  async countPendingInbox(taskId: string): Promise<number> {
    return currentClient().inbox.count({
      where: { target: taskId, status: "pending" },
    });
  }

  isTerminal(status: TaskStatus): boolean {
    return (
      status === "completed" || status === "failed" || status === "cancelled"
    );
  }
}
