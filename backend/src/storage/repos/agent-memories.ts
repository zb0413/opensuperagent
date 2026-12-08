import { currentClient } from "../client.js";
import { newId, nowIso } from "../../ids.js";

export interface AgentMemoryRecord {
  id: string;
  workspaceKey: string;
  key: string;
  title: string;
  content: string;
  source: string;
  sessionId: string | null;
  runId: string | null;
  importance: number;
  useCount: number;
  lastUsedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

type MemoryRow = AgentMemoryRecord;

function mapRow(row: MemoryRow): AgentMemoryRecord {
  return { ...row };
}

export class AgentMemoryRepo {
  async save(input: {
    workspaceKey: string;
    key: string;
    title: string;
    content: string;
    source: string;
    sessionId?: string | null;
    runId?: string | null;
    importance: number;
  }): Promise<AgentMemoryRecord> {
    const now = nowIso();
    const where = {
      workspaceKey_key: { workspaceKey: input.workspaceKey, key: input.key },
    };
    const row = await currentClient().agentMemory.upsert({
      where,
      create: {
        id: newId("mem"),
        workspaceKey: input.workspaceKey,
        key: input.key,
        title: input.title,
        content: input.content,
        source: input.source,
        sessionId: input.sessionId ?? null,
        runId: input.runId ?? null,
        importance: input.importance,
        useCount: 0,
        lastUsedAt: null,
        createdAt: now,
        updatedAt: now,
      },
      update: {
        title: input.title,
        content: input.content,
        source: input.source,
        sessionId: input.sessionId ?? null,
        runId: input.runId ?? null,
        importance: input.importance,
        updatedAt: now,
      },
    });
    return mapRow(row);
  }

  async listCandidates(workspaceKey: string, limit: number): Promise<AgentMemoryRecord[]> {
    const rows = await currentClient().agentMemory.findMany({
      where: { workspaceKey },
      orderBy: [{ importance: "desc" }, { updatedAt: "desc" }],
      take: limit,
    });
    return rows.map(mapRow);
  }

  async listAll(workspaceKey: string, limit: number): Promise<AgentMemoryRecord[]> {
    const rows = await currentClient().agentMemory.findMany({
      where: { workspaceKey },
      orderBy: [{ importance: "desc" }, { updatedAt: "desc" }],
      take: limit,
    });
    return rows.map(mapRow);
  }

  async getById(workspaceKey: string, id: string): Promise<AgentMemoryRecord | null> {
    const row = await currentClient().agentMemory.findFirst({
      where: { id, workspaceKey },
    });
    return row ? mapRow(row) : null;
  }

  async getByKey(workspaceKey: string, key: string): Promise<AgentMemoryRecord | null> {
    const row = await currentClient().agentMemory.findUnique({
      where: { workspaceKey_key: { workspaceKey, key } },
    });
    return row ? mapRow(row) : null;
  }

  async updateById(
    workspaceKey: string,
    id: string,
    patch: {
      key: string;
      title: string;
      content: string;
      importance: number;
    },
  ): Promise<AgentMemoryRecord | null> {
    const result = await currentClient().agentMemory.updateMany({
      where: { id, workspaceKey },
      data: { ...patch, updatedAt: nowIso() },
    });
    if (result.count === 0) return null;
    return this.getById(workspaceKey, id);
  }

  async touch(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    await currentClient().agentMemory.updateMany({
      where: { id: { in: ids } },
      data: { useCount: { increment: 1 }, lastUsedAt: nowIso() },
    });
  }

  async deleteById(workspaceKey: string, id: string): Promise<boolean> {
    const result = await currentClient().agentMemory.deleteMany({
      where: { id, workspaceKey },
    });
    return result.count > 0;
  }

  async deleteByKey(workspaceKey: string, key: string): Promise<boolean> {
    const result = await currentClient().agentMemory.deleteMany({
      where: { workspaceKey, key },
    });
    return result.count > 0;
  }

  async prune(workspaceKey: string, maxCount: number): Promise<number> {
    const count = await currentClient().agentMemory.count({ where: { workspaceKey } });
    const excess = count - maxCount;
    if (excess <= 0) return 0;
    const rows = await currentClient().agentMemory.findMany({
      where: { workspaceKey },
      orderBy: [{ importance: "asc" }, { updatedAt: "asc" }],
      take: excess,
      select: { id: true },
    });
    if (rows.length === 0) return 0;
    const result = await currentClient().agentMemory.deleteMany({
      where: { id: { in: rows.map((row) => row.id) } },
    });
    return result.count;
  }
}
