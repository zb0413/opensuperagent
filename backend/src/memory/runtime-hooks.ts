import type { AgentMemoryService } from "./service.js";
import { isMemoryTool } from "./tools.js";
import type { ErrorSignal } from "./types.js";
import {
  buildPitfallBlock as buildPitfallBlockFrom,
  errorFingerprint,
  PITFALL_LIMITS,
} from "./pitfall-memory.js";

export interface MemoryRuntimeHooksOptions {
  service: AgentMemoryService;
  workspaceKey: string;
  getRunId?: () => string;
  maxInjectionsPerRun?: number;
}

export interface MemoryRuntimeHooks {
  beginRun(runId: string): void;
  onToolError(signal: ErrorSignal): Promise<string>;
  buildStartupBlock(): Promise<string>;
  consumePendingPitfallBlock(): string;
}

export function createMemoryRuntimeHooks(
  options: MemoryRuntimeHooksOptions,
): MemoryRuntimeHooks {
  const maxInjections = Math.max(1, Math.trunc(options.maxInjectionsPerRun ?? 3));
  const seenByRun = new Map<string, Set<string>>();
  const countByRun = new Map<string, number>();
  let pendingBlocks: string[] = [];

  function dedupeKey(runId: string, signal: ErrorSignal): string {
    return `${runId}:${signal.toolName}:${errorFingerprint(signal.errorText, signal.toolName)}`;
  }

  return {
    beginRun(runId: string) {
      if (!runId) return;
      seenByRun.delete(runId);
      countByRun.delete(runId);
    },

    async onToolError(signal: ErrorSignal): Promise<string> {
      const errorText = (signal.errorText ?? "").trim();
      if (!errorText || isMemoryTool(signal.toolName)) return "";
      const runId = signal.runId || options.getRunId?.() || "";
      if (!runId) return "";

      const key = dedupeKey(runId, signal);
      const seen = seenByRun.get(runId) ?? new Set<string>();
      if (seen.has(key) || (countByRun.get(runId) ?? 0) >= maxInjections) return "";
      seen.add(key);
      seenByRun.set(runId, seen);

      try {
        const records = await options.service.recallPitfalls({
          workspaceKey: options.workspaceKey,
          error: errorText,
          toolName: signal.toolName,
          limit: PITFALL_LIMITS.defaultPitfalls,
          trackUsage: true,
        });
        if (records.length === 0) return "";

        const block = buildPitfallBlockFrom(records, {
          error: errorText,
          toolName: signal.toolName,
          maxChars: PITFALL_LIMITS.defaultBlockChars,
        });
        if (!block) return "";

        countByRun.set(runId, (countByRun.get(runId) ?? 0) + 1);
        if (!pendingBlocks.includes(block)) pendingBlocks.push(block);
        pendingBlocks = pendingBlocks.slice(-2);
        return block;
      } catch {
        return "";
      }
    },

    async buildStartupBlock(): Promise<string> {
      let decisions = "";
      try {
        decisions = await options.service.buildDecisionBlock({
          workspaceKey: options.workspaceKey,
        });
      } catch {
        decisions = "";
      }
      return [decisions, this.consumePendingPitfallBlock()].filter(Boolean).join("\n\n");
    },

    consumePendingPitfallBlock(): string {
      const block = pendingBlocks.join("\n\n");
      pendingBlocks = [];
      return block;
    },
  };
}
