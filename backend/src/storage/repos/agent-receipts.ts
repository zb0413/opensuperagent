import { currentClient } from "../client.js";
import type { AgentType } from "../../types.js";
import { nowIso } from "../../ids.js";

export type AgentReceiptStatus = "submitted" | "completed" | "failed" | "aborted";

export interface AgentRunReceipt {
  runId: string;
  sessionId: string;
  agentType: AgentType;
  status: AgentReceiptStatus;
  createdAt: string;
  updatedAt: string;
}

function mapReceipt(r: {
  runId: string;
  sessionId: string;
  agentType: string;
  status: string;
  createdAt: string;
  updatedAt: string;
}): AgentRunReceipt {
  return {
    runId: r.runId,
    sessionId: r.sessionId,
    agentType: r.agentType === "pi" ? "pi" : "pizza",
    status: r.status as AgentReceiptStatus,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

/** Durable per-Run receipts for non-Pizza agent runtimes. */
export class AgentReceiptRepo {
  async begin(runId: string, sessionId: string, agentType: AgentType): Promise<void> {
    const now = nowIso();
    await currentClient().agentRunReceipt.upsert({
      where: { runId },
      create: {
        runId,
        sessionId,
        agentType,
        status: "submitted",
        createdAt: now,
        updatedAt: now,
      },
      update: {
        sessionId,
        agentType,
        status: "submitted",
        updatedAt: now,
      },
    });
  }

  async finish(runId: string, status: Exclude<AgentReceiptStatus, "submitted">): Promise<void> {
    await currentClient().agentRunReceipt.update({
      where: { runId },
      data: { status, updatedAt: nowIso() },
    });
  }

  async get(runId: string): Promise<AgentRunReceipt | null> {
    const r = await currentClient().agentRunReceipt.findUnique({ where: { runId } });
    return r ? mapReceipt(r) : null;
  }
}
