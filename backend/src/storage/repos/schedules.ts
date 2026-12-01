import { newId, nowIso } from "../../ids.js";
import { currentClient } from "../client.js";
import type {
  ScheduledTask,
  ScheduleOccurrence,
  ScheduleOccurrenceStatus,
  ScheduleOccurrenceView,
  ScheduleRuleInput,
} from "../../types.js";

function mapTask(row: {
  id: string;
  name: string;
  prompt: string;
  enabled: number;
  archived: number;
  rule: string;
  createdAt: string;
  updatedAt: string;
}): ScheduledTask {
  return {
    id: row.id,
    name: row.name,
    prompt: row.prompt,
    enabled: row.enabled === 1,
    archived: row.archived === 1,
    rule: JSON.parse(row.rule) as ScheduleRuleInput,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapOccurrence(row: {
  id: string;
  scheduleId: string;
  scheduledAt: string;
  status: string;
  taskId: string | null;
  triggerId: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}): ScheduleOccurrence {
  return {
    id: row.id,
    scheduleId: row.scheduleId,
    scheduledAt: row.scheduledAt,
    status: row.status as ScheduleOccurrenceStatus,
    taskId: row.taskId,
    triggerId: row.triggerId,
    error: row.error,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class ScheduleRepo {
  async insert(input: {
    name: string;
    prompt: string;
    rule: ScheduleRuleInput;
    enabled?: boolean;
  }): Promise<ScheduledTask> {
    const now = nowIso();
    const row = await currentClient().scheduledTask.create({
      data: {
        id: newId("sched"),
        name: input.name,
        prompt: input.prompt,
        enabled: input.enabled === false ? 0 : 1,
        archived: 0,
        rule: JSON.stringify(input.rule),
        createdAt: now,
        updatedAt: now,
      },
    });
    return mapTask(row);
  }

  async get(id: string): Promise<ScheduledTask | null> {
    const row = await currentClient().scheduledTask.findUnique({ where: { id } });
    return row ? mapTask(row) : null;
  }

  async list(options?: { includeArchived?: boolean }): Promise<ScheduledTask[]> {
    const rows = await currentClient().scheduledTask.findMany({
      where: options?.includeArchived ? undefined : { archived: 0 },
      orderBy: { createdAt: "desc" },
    });
    return rows.map(mapTask);
  }

  async listEnabled(): Promise<ScheduledTask[]> {
    const rows = await currentClient().scheduledTask.findMany({
      where: { enabled: 1, archived: 0 },
      orderBy: { createdAt: "asc" },
    });
    return rows.map(mapTask);
  }

  async update(
    id: string,
    patch: { name?: string; prompt?: string; rule?: ScheduleRuleInput; enabled?: boolean },
  ): Promise<ScheduledTask | null> {
    const data: Record<string, string | number> = { updatedAt: nowIso() };
    if (patch.name !== undefined) data.name = patch.name;
    if (patch.prompt !== undefined) data.prompt = patch.prompt;
    if (patch.rule !== undefined) data.rule = JSON.stringify(patch.rule);
    if (patch.enabled !== undefined) data.enabled = patch.enabled ? 1 : 0;
    const row = await currentClient().scheduledTask.update({
      where: { id },
      data,
    });
    return mapTask(row);
  }

  async archive(id: string): Promise<boolean> {
    const result = await currentClient().scheduledTask.updateMany({
      where: { id, archived: 0 },
      data: { archived: 1, enabled: 0, updatedAt: nowIso() },
    });
    return result.count > 0;
  }
}

export class ScheduleOccurrenceRepo {
  async reserve(input: {
    scheduleId: string;
    scheduledAt: string;
  }): Promise<ScheduleOccurrence | null> {
    const now = nowIso();
    await currentClient().scheduleOccurrence.upsert({
      where: {
        scheduleId_scheduledAt: {
          scheduleId: input.scheduleId,
          scheduledAt: input.scheduledAt,
        },
      },
      create: {
        id: newId("occ"),
        scheduleId: input.scheduleId,
        scheduledAt: input.scheduledAt,
        status: "pending",
        createdAt: now,
        updatedAt: now,
      },
      update: {},
    });
    const claimed = await currentClient().scheduleOccurrence.updateMany({
      where: {
        scheduleId: input.scheduleId,
        scheduledAt: input.scheduledAt,
        status: "pending",
      },
      data: { status: "running", updatedAt: now },
    });
    if (!claimed.count) return null;
    return this.getByKey(input.scheduleId, input.scheduledAt);
  }

  async getByKey(scheduleId: string, scheduledAt: string): Promise<ScheduleOccurrence | null> {
    const row = await currentClient().scheduleOccurrence.findUnique({
      where: { scheduleId_scheduledAt: { scheduleId, scheduledAt } },
    });
    return row ? mapOccurrence(row) : null;
  }

  async findByTriggerId(triggerId: string): Promise<ScheduleOccurrence | null> {
    const row = await currentClient().scheduleOccurrence.findFirst({ where: { triggerId } });
    return row ? mapOccurrence(row) : null;
  }

  async listRunning(): Promise<ScheduleOccurrence[]> {
    const rows = await currentClient().scheduleOccurrence.findMany({
      where: { status: "running" },
      orderBy: { scheduledAt: "asc" },
    });
    return rows.map(mapOccurrence);
  }

  async listRange(fromIso: string, toIso: string): Promise<ScheduleOccurrenceView[]> {
    const rows = await currentClient().scheduleOccurrence.findMany({
      where: { scheduledAt: { gte: fromIso, lte: toIso } },
      include: { schedule: true },
      orderBy: { scheduledAt: "asc" },
    });
    return rows.map((row) => ({
      ...mapOccurrence(row),
      scheduleName: row.schedule.name,
    }));
  }

  async attachTask(id: string, triggerId: string, taskId?: string): Promise<void> {
    await currentClient().scheduleOccurrence.update({
      where: { id },
      data: {
        triggerId,
        ...(taskId ? { taskId } : {}),
        updatedAt: nowIso(),
      },
    });
  }

  async finish(
    id: string,
    status: Exclude<ScheduleOccurrenceStatus, "pending" | "running">,
    error?: string | null,
  ): Promise<void> {
    await currentClient().scheduleOccurrence.update({
      where: { id },
      data: { status, error: error ?? null, updatedAt: nowIso() },
    });
  }
}
