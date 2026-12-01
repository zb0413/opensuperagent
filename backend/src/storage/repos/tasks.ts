import { currentClient } from "../client.js";
import type {
  SubscriptionRole,
  Task,
  TaskResult,
  TaskStatus,
  WorkerDefinitionSpec,
} from "../../types.js";
import type { ThreadRepo } from "./threads.js";
import { newId, nowIso } from "../../ids.js";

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
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

const OPEN_STATUSES: TaskStatus[] = ["pending", "active", "waiting"];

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
  }): Promise<Task> {
    const id = newId("task");
    const now = nowIso();
    const status = input.status ?? "pending";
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

  async updateWorkspacePath(id: string, path: string): Promise<void> {
    await currentClient().task.update({
      where: { id },
      data: { workspacePath: path, updatedAt: nowIso() },
    });
  }

  async findTaskForTrigger(triggerId: string): Promise<Task | null> {
    const item = await currentClient().inbox.findFirst({ where: { triggerId } });
    if (!item) return null;
    const r = await currentClient().task.findUnique({ where: { id: item.target } });
    return r ? mapTask(r) : null;
  }

  isTerminal(status: TaskStatus): boolean {
    return (
      status === "completed" || status === "failed" || status === "cancelled"
    );
  }
}
