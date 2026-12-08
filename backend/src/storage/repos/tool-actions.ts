import { currentClient } from "../client.js";
import type { ToolAction } from "../../types.js";
import { nowIso } from "../../ids.js";

/** A tool action that has been claimed but has not produced its result yet. */
export const TOOL_ACTION_PENDING = { status: "pending" } as const;

export function isPendingToolAction(action: { result: unknown } | null): boolean {
  const result = action?.result as { status?: unknown } | null | undefined;
  return result?.status === "pending";
}

function mapAction(r: {
  sessionId: string;
  toolCallId: string;
  runId: string;
  tool: string;
  result: string;
  createdAt: string;
}): ToolAction {
  return {
    sessionId: r.sessionId,
    toolCallId: r.toolCallId,
    runId: r.runId,
    tool: r.tool,
    result: JSON.parse(r.result) as unknown,
    createdAt: r.createdAt,
  };
}

export class ToolActionRepo {
  async get(sessionId: string, toolCallId: string): Promise<ToolAction | null> {
    const r = await currentClient().toolAction.findUnique({
      where: { sessionId_toolCallId: { sessionId, toolCallId } },
    });
    return r ? mapAction(r) : null;
  }

  async recordOrGet(input: {
    sessionId: string;
    toolCallId: string;
    runId: string;
    tool: string;
    result: unknown;
  }): Promise<{ action: ToolAction; created: boolean }> {
    const existing = await this.get(input.sessionId, input.toolCallId);
    if (existing) return { action: existing, created: false };

    const createdAt = nowIso();
    try {
      await currentClient().toolAction.create({
        data: {
          sessionId: input.sessionId,
          toolCallId: input.toolCallId,
          runId: input.runId,
          tool: input.tool,
          result: JSON.stringify(input.result),
          createdAt,
        },
      });
      return {
        action: {
          sessionId: input.sessionId,
          toolCallId: input.toolCallId,
          runId: input.runId,
          tool: input.tool,
          result: input.result,
          createdAt,
        },
        created: true,
      };
    } catch {
      const again = await this.get(input.sessionId, input.toolCallId);
      if (again) return { action: again, created: false };
      throw new Error(
        `Failed to record tool action ${input.sessionId}/${input.toolCallId}`,
      );
    }
  }

  /** Atomically reserve a tool call. Only the claimer may settle it. */
  async claim(input: {
    sessionId: string;
    toolCallId: string;
    runId: string;
    tool: string;
  }): Promise<{ action: ToolAction; created: boolean }> {
    return this.recordOrGet({ ...input, result: TOOL_ACTION_PENDING });
  }

  /** Replace a pending claim with the final result. Completed results are immutable. */
  async settle(
    sessionId: string,
    toolCallId: string,
    result: unknown,
  ): Promise<void> {
    const existing = await this.get(sessionId, toolCallId);
    if (!existing || !isPendingToolAction(existing)) return;
    await currentClient().toolAction.update({
      where: { sessionId_toolCallId: { sessionId, toolCallId } },
      data: { result: JSON.stringify(result) },
    });
  }

  /** Drop a pending claim so a failed or abandoned tool call can be retried. */
  async release(sessionId: string, toolCallId: string): Promise<void> {
    const existing = await this.get(sessionId, toolCallId);
    if (!existing || !isPendingToolAction(existing)) return;
    await currentClient().toolAction.delete({
      where: { sessionId_toolCallId: { sessionId, toolCallId } },
    });
  }

  async listByRun(runId: string): Promise<ToolAction[]> {
    const rows = await currentClient().toolAction.findMany({
      where: { runId },
      orderBy: { createdAt: "asc" },
    });
    return rows.map(mapAction);
  }
}
