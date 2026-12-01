import { currentClient } from "../client.js";
import type { Trigger, TriggerStatus } from "../../types.js";
import { newId, nowIso } from "../../ids.js";

function mapTrigger(r: {
  id: string;
  source: string;
  externalId: string;
  threadId: string | null;
  actorId: string | null;
  payloadRef: string;
  preview: string;
  status: string;
  createdAt: string;
}): Trigger {
  return {
    id: r.id,
    source: r.source,
    externalId: r.externalId,
    threadId: r.threadId,
    actorId: r.actorId,
    payloadRef: r.payloadRef,
    preview: r.preview,
    status: r.status as TriggerStatus,
    createdAt: r.createdAt,
  };
}

export class TriggerRepo {
  async findByExternal(source: string, externalId: string): Promise<Trigger | null> {
    const r = await currentClient().trigger.findUnique({
      where: { source_externalId: { source, externalId } },
    });
    return r ? mapTrigger(r) : null;
  }

  async get(id: string): Promise<Trigger | null> {
    const r = await currentClient().trigger.findUnique({ where: { id } });
    return r ? mapTrigger(r) : null;
  }

  async insert(input: {
    source: string;
    externalId: string;
    threadId?: string | null;
    actorId?: string | null;
    payloadRef: string;
    preview: string;
    status: TriggerStatus;
  }): Promise<Trigger> {
    const id = newId("trg");
    const createdAt = nowIso();
    await currentClient().trigger.create({
      data: {
        id,
        source: input.source,
        externalId: input.externalId,
        threadId: input.threadId ?? null,
        actorId: input.actorId ?? null,
        payloadRef: input.payloadRef,
        preview: input.preview,
        status: input.status,
        createdAt,
      },
    });
    return {
      id,
      source: input.source,
      externalId: input.externalId,
      threadId: input.threadId ?? null,
      actorId: input.actorId ?? null,
      payloadRef: input.payloadRef,
      preview: input.preview,
      status: input.status,
      createdAt,
    };
  }

  async setStatus(id: string, from: TriggerStatus, to: TriggerStatus): Promise<boolean> {
    const result = await currentClient().trigger.updateMany({
      where: { id, status: from },
      data: { status: to },
    });
    return result.count > 0;
  }

  async listPending(): Promise<Trigger[]> {
    const rows = await currentClient().trigger.findMany({
      where: { status: "pending" },
      orderBy: { createdAt: "asc" },
    });
    return rows.map(mapTrigger);
  }

  async countPending(): Promise<number> {
    return currentClient().trigger.count({ where: { status: "pending" } });
  }
}
