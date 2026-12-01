import { currentClient } from "../client.js";
import type { ToolAction } from "../../types.js";
import { nowIso } from "../../ids.js";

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

  async listByRun(runId: string): Promise<ToolAction[]> {
    const rows = await currentClient().toolAction.findMany({
      where: { runId },
      orderBy: { createdAt: "asc" },
    });
    return rows.map(mapAction);
  }
}
