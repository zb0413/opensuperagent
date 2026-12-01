import { currentClient } from "../client.js";
import type { Delivery, DeliveryStatus } from "../../types.js";
import { newId, nowIso } from "../../ids.js";

function mapDelivery(r: {
  id: string;
  idempotencyKey: string;
  channel: string;
  target: string;
  content: string;
  status: string;
  externalMessageId: string | null;
  createdAt: string;
  updatedAt: string;
}): Delivery {
  return {
    id: r.id,
    idempotencyKey: r.idempotencyKey,
    channel: r.channel,
    target: r.target,
    content: r.content,
    status: r.status as DeliveryStatus,
    externalMessageId: r.externalMessageId,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

export class DeliveryRepo {
  async get(id: string): Promise<Delivery | null> {
    const r = await currentClient().delivery.findUnique({ where: { id } });
    return r ? mapDelivery(r) : null;
  }

  async findByKey(idempotencyKey: string): Promise<Delivery | null> {
    const r = await currentClient().delivery.findUnique({ where: { idempotencyKey } });
    return r ? mapDelivery(r) : null;
  }

  async insert(input: {
    idempotencyKey: string;
    channel: string;
    target: string;
    content: string;
  }): Promise<Delivery> {
    const existing = await this.findByKey(input.idempotencyKey);
    if (existing) return existing;

    const id = newId("dlv");
    const now = nowIso();
    await currentClient().delivery.create({
      data: {
        id,
        idempotencyKey: input.idempotencyKey,
        channel: input.channel,
        target: input.target,
        content: input.content,
        status: "pending",
        createdAt: now,
        updatedAt: now,
      },
    });
    return {
      id,
      idempotencyKey: input.idempotencyKey,
      channel: input.channel,
      target: input.target,
      content: input.content,
      status: "pending",
      externalMessageId: null,
      createdAt: now,
      updatedAt: now,
    };
  }

  async markSent(id: string, externalMessageId: string | null): Promise<boolean> {
    const result = await currentClient().delivery.updateMany({
      where: { id, status: { in: ["pending", "sending"] } },
      data: { status: "sent", externalMessageId, updatedAt: nowIso() },
    });
    return result.count > 0;
  }

  async markStatus(id: string, from: DeliveryStatus, to: DeliveryStatus): Promise<boolean> {
    const result = await currentClient().delivery.updateMany({
      where: { id, status: from },
      data: { status: to, updatedAt: nowIso() },
    });
    return result.count > 0;
  }

  async listPending(): Promise<Delivery[]> {
    const rows = await currentClient().delivery.findMany({
      where: { status: "pending" },
      orderBy: { createdAt: "asc" },
    });
    return rows.map(mapDelivery);
  }

  async listByTarget(channel: string, target: string, limit = 100): Promise<Delivery[]> {
    const rows = await currentClient().delivery.findMany({
      where: { channel, target },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
    return rows.map(mapDelivery);
  }

  async hasExternalMessageId(externalMessageId: string): Promise<boolean> {
    const count = await currentClient().delivery.count({
      where: { externalMessageId },
    });
    return count > 0;
  }

  async recoverInterrupted(): Promise<number> {
    const result = await currentClient().delivery.updateMany({
      where: { status: "sending" },
      data: { status: "unknown", updatedAt: nowIso() },
    });
    return result.count;
  }

  async listBlockedTargets(): Promise<Set<string>> {
    const rows = await currentClient().delivery.findMany({
      where: { status: { in: ["sending", "unknown"] } },
      select: { channel: true, target: true },
      distinct: ["channel", "target"],
    });
    return new Set(rows.map((r) => `${r.channel}:${r.target}`));
  }

  async listUnknown(): Promise<Delivery[]> {
    const rows = await currentClient().delivery.findMany({
      where: { status: "unknown" },
    });
    return rows.map(mapDelivery);
  }
}
