import { currentClient } from "../client.js";
import type { InboxItem, InboxMode, InboxStatus } from "../../types.js";
import { newId, nowIso } from "../../ids.js";

function mapInbox(r: {
  id: string;
  target: string;
  triggerId: string;
  steer: number;
  mode: string;
  status: string;
  runId: string | null;
  createdAt: string;
}): InboxItem {
  return {
    id: r.id,
    target: r.target,
    triggerId: r.triggerId,
    steer: r.steer === 1,
    mode: r.mode as InboxMode,
    status: r.status as InboxStatus,
    runId: r.runId,
    createdAt: r.createdAt,
  };
}

export class InboxRepo {
  async insert(input: {
    target: string;
    triggerId: string;
    steer?: boolean;
    mode?: InboxMode;
  }): Promise<InboxItem> {
    const id = newId("inb");
    const createdAt = nowIso();
    const mode = input.mode ?? "execute";
    const status: InboxStatus = mode === "observe" ? "observed" : "pending";
    await currentClient().inbox.create({
      data: {
        id,
        target: input.target,
        triggerId: input.triggerId,
        steer: input.steer ? 1 : 0,
        mode,
        status,
        createdAt,
      },
    });
    return {
      id,
      target: input.target,
      triggerId: input.triggerId,
      steer: !!input.steer,
      mode,
      status,
      runId: null,
      createdAt,
    };
  }

  async insertOrGet(input: {
    target: string;
    triggerId: string;
    steer?: boolean;
    mode?: InboxMode;
  }): Promise<{ item: InboxItem; created: boolean }> {
    const existing = await this.findByTargetTrigger(input.target, input.triggerId);
    if (existing) return { item: existing, created: false };
    try {
      return { item: await this.insert(input), created: true };
    } catch (err) {
      const again = await this.findByTargetTrigger(input.target, input.triggerId);
      if (again) return { item: again, created: false };
      throw err;
    }
  }

  async findByTargetTrigger(target: string, triggerId: string): Promise<InboxItem | null> {
    const r = await currentClient().inbox.findUnique({
      where: { target_triggerId: { target, triggerId } },
    });
    return r ? mapInbox(r) : null;
  }

  /** Move a pending execute item to another target without changing its id. */
  async retarget(
    triggerId: string,
    fromTarget: string,
    toTarget: string,
  ): Promise<number> {
    if (await this.findByTargetTrigger(toTarget, triggerId)) return 0;
    try {
      const result = await currentClient().inbox.updateMany({
        where: {
          triggerId,
          target: fromTarget,
          mode: "execute",
          status: "pending",
        },
        data: { target: toTarget },
      });
      return result.count;
    } catch (err) {
      if (await this.findByTargetTrigger(toTarget, triggerId)) return 0;
      throw err;
    }
  }

  async listPending(target: string): Promise<InboxItem[]> {
    const rows = await currentClient().inbox.findMany({
      where: { target, mode: "execute", status: "pending" },
      orderBy: { createdAt: "asc" },
    });
    return rows.map(mapInbox);
  }

  async listAccepted(runId: string): Promise<InboxItem[]> {
    const rows = await currentClient().inbox.findMany({
      where: { runId, mode: "execute", status: "accepted" },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    return rows.map(mapInbox);
  }

  async bindToRun(ids: string[], runId: string): Promise<void> {
    await currentClient().inbox.updateMany({
      where: {
        id: { in: ids },
        mode: "execute",
        status: "pending",
      },
      data: { runId, status: "accepted" },
    });
  }

  async markDone(ids: string[]): Promise<void> {
    await currentClient().inbox.updateMany({
      where: {
        id: { in: ids },
        status: { in: ["pending", "accepted"] },
      },
      data: { status: "done" },
    });
  }

  async cancelPending(target: string): Promise<number> {
    const result = await currentClient().inbox.updateMany({
      where: { target, mode: "execute", status: "pending" },
      data: { status: "cancelled" },
    });
    return result.count;
  }

  async existsForRun(triggerId: string, runId: string): Promise<boolean> {
    const count = await currentClient().inbox.count({
      where: { triggerId, target: "router", runId },
    });
    return count > 0;
  }
}
