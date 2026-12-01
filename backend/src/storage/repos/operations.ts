import { currentClient } from "../client.js";
import type { Operation, OperationStatus } from "../../types.js";
import { newId, nowIso } from "../../ids.js";

function mapOp(r: {
  id: string;
  taskId: string;
  cmd: string;
  status: string;
  pgid: number | null;
  procStartTime: string | null;
  deadlineAt: string | null;
  logPath: string | null;
  exitCode: number | null;
  createdAt: string;
  updatedAt: string;
}): Operation {
  return {
    id: r.id,
    taskId: r.taskId,
    cmd: r.cmd,
    status: r.status as OperationStatus,
    pgid: r.pgid,
    procStartTime: r.procStartTime,
    deadlineAt: r.deadlineAt,
    logPath: r.logPath,
    exitCode: r.exitCode,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

export class OperationRepo {
  async get(id: string): Promise<Operation | null> {
    const r = await currentClient().operation.findUnique({ where: { id } });
    return r ? mapOp(r) : null;
  }

  async findActiveForTask(taskId: string): Promise<Operation | null> {
    const r = await currentClient().operation.findFirst({
      where: {
        taskId,
        status: { in: ["pending", "running", "unknown"] },
      },
    });
    return r ? mapOp(r) : null;
  }

  async insert(input: {
    taskId: string;
    cmd: string;
    deadlineAt?: string | null;
    logPath?: string | null;
  }): Promise<Operation> {
    const id = newId("op");
    const now = nowIso();
    await currentClient().operation.create({
      data: {
        id,
        taskId: input.taskId,
        cmd: input.cmd,
        status: "pending",
        deadlineAt: input.deadlineAt ?? null,
        logPath: input.logPath ?? null,
        createdAt: now,
        updatedAt: now,
      },
    });
    return {
      id,
      taskId: input.taskId,
      cmd: input.cmd,
      status: "pending",
      pgid: null,
      procStartTime: null,
      deadlineAt: input.deadlineAt ?? null,
      logPath: input.logPath ?? null,
      exitCode: null,
      createdAt: now,
      updatedAt: now,
    };
  }

  async markRunning(
    id: string,
    pgid: number,
    procStartTime: string,
    logPath: string,
  ): Promise<boolean> {
    const result = await currentClient().operation.updateMany({
      where: { id, status: "pending" },
      data: {
        status: "running",
        pgid,
        procStartTime,
        logPath,
        updatedAt: nowIso(),
      },
    });
    return result.count > 0;
  }

  async finish(
    id: string,
    from: OperationStatus[],
    to: Exclude<OperationStatus, "pending" | "running">,
    exitCode: number | null,
  ): Promise<boolean> {
    const result = await currentClient().operation.updateMany({
      where: { id, status: { in: from } },
      data: { status: to, exitCode, updatedAt: nowIso() },
    });
    return result.count > 0;
  }

  async listIncomplete(): Promise<Operation[]> {
    const rows = await currentClient().operation.findMany({
      where: { status: { in: ["pending", "running"] } },
      orderBy: { createdAt: "asc" },
    });
    return rows.map(mapOp);
  }

  async listUnknown(): Promise<Operation[]> {
    const rows = await currentClient().operation.findMany({
      where: { status: "unknown" },
    });
    return rows.map(mapOp);
  }

  async setPgid(id: string, pgid: number): Promise<void> {
    await currentClient().operation.update({
      where: { id },
      data: { pgid, updatedAt: nowIso() },
    });
  }
}
