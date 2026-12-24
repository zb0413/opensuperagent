import { currentClient } from "../client.js";
import type { SessionRow, Run, RunStatus } from "../../types.js";
import { newId, nowIso } from "../../ids.js";

function mapSession(r: {
  id: string;
  owner: string;
  eventsPath: string;
  createdAt: string;
}): SessionRow {
  return {
    id: r.id,
    owner: r.owner,
    eventsPath: r.eventsPath,
    createdAt: r.createdAt,
  };
}

function mapRun(r: {
  id: string;
  sessionId: string;
  status: string;
  inputTokens: number | null;
  outputTokens: number | null;
  createdAt: string;
  updatedAt: string;
}): Run {
  return {
    id: r.id,
    sessionId: r.sessionId,
    status: r.status as RunStatus,
    inputTokens: r.inputTokens,
    outputTokens: r.outputTokens,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

export class SessionRepo {
  async getByOwner(owner: string): Promise<SessionRow | null> {
    const r = await currentClient().session.findUnique({ where: { owner } });
    return r ? mapSession(r) : null;
  }

  async get(id: string): Promise<SessionRow | null> {
    const r = await currentClient().session.findUnique({ where: { id } });
    return r ? mapSession(r) : null;
  }

  async ensure(owner: string, eventsPath: string): Promise<SessionRow> {
    const existing = await this.getByOwner(owner);
    if (existing) return existing;
    const id = newId("ses");
    const createdAt = nowIso();
    await currentClient().session.create({
      data: { id, owner, eventsPath, createdAt },
    });
    return { id, owner, eventsPath, createdAt };
  }

  async listAll(): Promise<SessionRow[]> {
    const rows = await currentClient().session.findMany();
    return rows.map(mapSession);
  }
}

export class RunRepo {
  async get(id: string): Promise<Run | null> {
    const r = await currentClient().run.findUnique({ where: { id } });
    return r ? mapRun(r) : null;
  }

  async latest(sessionId: string): Promise<Run | null> {
    const r = await currentClient().run.findFirst({
      where: { sessionId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
    return r ? mapRun(r) : null;
  }

  async create(sessionId: string): Promise<Run> {
    const id = newId("run");
    const now = nowIso();
    await currentClient().run.create({
      data: {
        id,
        sessionId,
        status: "pending",
        createdAt: now,
        updatedAt: now,
      },
    });
    return {
      id,
      sessionId,
      status: "pending",
      inputTokens: null,
      outputTokens: null,
      createdAt: now,
      updatedAt: now,
    };
  }

  async transition(id: string, from: RunStatus, to: RunStatus): Promise<boolean> {
    const result = await currentClient().run.updateMany({
      where: { id, status: from },
      data: { status: to, updatedAt: nowIso() },
    });
    return result.count > 0;
  }

  /** Persist estimated/real token usage captured during a Run. */
  async recordTokenUsage(
    id: string,
    inputTokens?: number,
    outputTokens?: number,
  ): Promise<void> {
    if (inputTokens === undefined && outputTokens === undefined) return;
    await currentClient().run.updateMany({
      where: { id },
      data: {
        ...(inputTokens !== undefined ? { inputTokens } : {}),
        ...(outputTokens !== undefined ? { outputTokens } : {}),
        updatedAt: nowIso(),
      },
    });
  }

  async findActive(sessionId: string): Promise<Run | null> {
    const r = await currentClient().run.findFirst({
      where: { sessionId, status: { in: ["pending", "submitted"] } },
    });
    return r ? mapRun(r) : null;
  }

  async listIncomplete(): Promise<Run[]> {
    const rows = await currentClient().run.findMany({
      where: { status: { in: ["pending", "submitted"] } },
      orderBy: { createdAt: "asc" },
    });
    return rows.map(mapRun);
  }

  /** All runs of a session, oldest first (timing analysis). */
  async listBySession(sessionId: string): Promise<Run[]> {
    const rows = await currentClient().run.findMany({
      where: { sessionId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    return rows.map(mapRun);
  }
}
