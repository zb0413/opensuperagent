import type { EventBus } from "../events/bus.js";
import type { AgentMemoryService } from "../memory/service.js";
import type { Store } from "../storage/index.js";
import type { ContextLimitsConfig, ContextUsage, ModelLimits } from "./types.js";
import { buildCompactionCard, compactionBlock } from "./compactor.js";
import type { CompactionCard } from "./types.js";
import { UsageMonitor, usageFromPayload } from "./usage-monitor.js";

export interface ContextRunDeps {
  config: ContextLimitsConfig;
  limits: ModelLimits;
  memory: AgentMemoryService;
  workspaceKey: string;
  sessionId: string;
  runId: string;
  scope: string;
  events: EventBus;
  store: Store;
}

/**
 * Per-Run context governance: sample occupancy, compact at the threshold,
 * capture real SDK usage opportunistically, and persist a usage metric event.
 */
export class ContextRun {
  private readonly monitor = new UsageMonitor();
  private card: CompactionCard | null = null;

  constructor(private readonly deps: ContextRunDeps) {}

  /** Sample pre-prompt occupancy and build a compaction card if over threshold. */
  async prepare(texts: string[], currentText: string): Promise<{
    usage: ContextUsage;
    injection: string;
  }> {
    const usage = this.monitor.sample({
      texts,
      limits: this.deps.limits,
      tokensPerChar: this.deps.config.tokensPerChar,
    });
    if (usage.ratio < this.deps.config.compactionThresholdRatio)
      return { usage, injection: "" };

    this.card = await buildCompactionCard({
      service: this.deps.memory,
      workspaceKey: this.deps.workspaceKey,
      sessionId: this.deps.sessionId,
      runId: this.deps.runId,
      currentText,
      tokensPerChar: this.deps.config.tokensPerChar,
    });
    this.deps.events.emit({
      scope: this.deps.scope,
      kind: "context_compaction",
      summary: `Context compacted at ${(usage.ratio * 100).toFixed(0)}% occupancy`,
      payload: {
        runId: this.deps.runId,
        ratio: usage.ratio,
        estimatedTokens: usage.estimatedTokens,
        contextWindow: usage.contextWindow,
        source: this.deps.limits.source,
        memoryKey: this.card.memoryKey,
      },
    });
    return { usage, injection: compactionBlock(this.card) };
  }

  /** Opportunistically capture token usage from an SDK event payload. */
  capture(payload: unknown): void {
    const usage = usageFromPayload(payload);
    if (usage) this.monitor.capture(usage);
  }

  /** Persist final occupancy and emit a context usage metric event. */
  async finish(texts: string[]): Promise<ContextUsage> {
    const usage = this.monitor.sample({
      texts,
      limits: this.deps.limits,
      tokensPerChar: this.deps.config.tokensPerChar,
    });
    await this.deps.store.runs.recordTokenUsage(
      this.deps.runId,
      usage.inputTokens ?? usage.estimatedTokens,
      usage.outputTokens,
    );
    this.deps.events.emit({
      scope: this.deps.scope,
      kind: "context_usage",
      summary: `Context occupancy ${(usage.ratio * 100).toFixed(0)}% (${usage.estimatedTokens}/${usage.contextWindow})`,
      payload: {
        runId: this.deps.runId,
        estimatedTokens: usage.estimatedTokens,
        contextWindow: usage.contextWindow,
        ratio: usage.ratio,
        real: usage.real,
        ...(usage.inputTokens !== undefined ? { inputTokens: usage.inputTokens } : {}),
        ...(usage.outputTokens !== undefined ? { outputTokens: usage.outputTokens } : {}),
        limitSource: this.deps.limits.source,
        compacted: this.card !== null,
        ...(this.card ? { memoryKey: this.card.memoryKey } : {}),
      },
    });
    return usage;
  }

  /**
   * Handle a `length` stop. Returns true when the caller should suppress the
   * error (i.e. continue with the compacted state instead of failing).
   */
  handleOverflow(stop: string, usage: ContextUsage): boolean {
    if (stop !== "length") return false;
    const strategy = this.deps.config.onOverflow;
    this.deps.events.emit({
      scope: this.deps.scope,
      kind: "context_overflow",
      summary: `Context window exhausted (${(usage.ratio * 100).toFixed(0)}%); strategy=${strategy}`,
      payload: {
        runId: this.deps.runId,
        ratio: usage.ratio,
        contextWindow: usage.contextWindow,
        strategy,
        compacted: this.card !== null,
      },
    });
    return strategy !== "error";
  }
}
