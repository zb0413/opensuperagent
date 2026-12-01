import { currentClient, isInTransaction, runWithClient } from "../client.js";
import type { Thread, ThreadEvent, ThreadStatus } from "../../types.js";
import { newId, nowIso } from "../../ids.js";

function mapThread(r: {
  id: string;
  source: string;
  externalKey: string;
  status: string;
  ownerTaskId: string | null;
  lastSeq: number;
  createdAt: string;
  updatedAt: string;
}): Thread {
  return {
    id: r.id,
    source: r.source,
    externalKey: r.externalKey,
    status: r.status as ThreadStatus,
    ownerTaskId: r.ownerTaskId,
    lastSeq: r.lastSeq,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

function mapThreadEvent(r: {
  id: string;
  threadId: string;
  seq: number;
  triggerId: string | null;
  kind: string;
  summary: string;
  payloadRef: string | null;
  createdAt: string;
}): ThreadEvent {
  return {
    id: r.id,
    threadId: r.threadId,
    seq: r.seq,
    triggerId: r.triggerId,
    kind: r.kind,
    summary: r.summary,
    payloadRef: r.payloadRef,
    createdAt: r.createdAt,
  };
}

export class ThreadRepo {
  async get(id: string): Promise<Thread | null> {
    const r = await currentClient().thread.findUnique({ where: { id } });
    return r ? mapThread(r) : null;
  }

  async ensure(input: {
    id: string;
    source: string;
    externalKey?: string | null;
  }): Promise<Thread> {
    const now = nowIso();
    const db = currentClient();
    const existing = await db.thread.findUnique({ where: { id: input.id } });
    if (existing) {
      await db.thread.update({
        where: { id: input.id },
        data: {
          updatedAt: now,
          ...(existing.source === "system" ? { source: input.source } : {}),
        },
      });
    } else {
      await db.thread.create({
        data: {
          id: input.id,
          source: input.source,
          externalKey: input.externalKey ?? input.id,
          status: "active",
          createdAt: now,
          updatedAt: now,
        },
      });
    }
    return (await this.get(input.id))!;
  }

  async claimOwner(threadId: string, taskId: string): Promise<void> {
    const db = currentClient();
    const thread = await db.thread.findUnique({ where: { id: threadId } });
    if (!thread) return;
    if (thread.ownerTaskId) {
      const owner = await db.task.findUnique({ where: { id: thread.ownerTaskId } });
      if (!owner || !["completed", "failed", "cancelled"].includes(owner.status)) return;
    }
    await db.thread.update({
      where: { id: threadId },
      data: { ownerTaskId: taskId, updatedAt: nowIso() },
    });
  }

  async appendEvent(input: {
    threadId: string;
    triggerId?: string | null;
    kind: string;
    summary: string;
    payloadRef?: string | null;
  }): Promise<ThreadEvent> {
    const run = async (): Promise<ThreadEvent> => {
      const db = currentClient();
      const thread = await db.thread.findUnique({ where: { id: input.threadId } });
      if (!thread) throw new Error(`Unknown Thread ${input.threadId}`);
      const seq = thread.lastSeq + 1;
      const now = nowIso();
      const updated = await db.thread.updateMany({
        where: { id: thread.id, lastSeq: thread.lastSeq },
        data: { lastSeq: seq, updatedAt: now },
      });
      if (updated.count !== 1) throw new Error(`Thread ${thread.id} sequence conflict`);

      const event: ThreadEvent = {
        id: newId("tev"),
        threadId: thread.id,
        seq,
        triggerId: input.triggerId ?? null,
        kind: input.kind,
        summary: input.summary,
        payloadRef: input.payloadRef ?? null,
        createdAt: now,
      };
      await db.threadEvent.create({
        data: {
          id: event.id,
          threadId: event.threadId,
          seq: event.seq,
          triggerId: event.triggerId,
          kind: event.kind,
          summary: event.summary,
          payloadRef: event.payloadRef,
          createdAt: event.createdAt,
        },
      });
      return event;
    };

    if (isInTransaction()) return run();
    return currentClient().$transaction(
      (tx) => runWithClient(tx as never, run),
      { maxWait: 30000, timeout: 60000 },
    );
  }

  async listEvents(threadId: string, afterSeq = 0, limit = 100): Promise<ThreadEvent[]> {
    const rows = await currentClient().threadEvent.findMany({
      where: { threadId, seq: { gt: afterSeq } },
      orderBy: { seq: "asc" },
      take: Math.max(1, Math.min(limit, 500)),
    });
    return rows.map(mapThreadEvent);
  }
}
