import type { EventBus } from "../events/bus.js";
import { logger } from "../logging/index.js";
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
  private currentText = "";

  constructor(private readonly deps: ContextRunDeps) {}

  /** Build and persist the compaction card once, emitting its journal event. */
  private async ensureCard(currentText: string, usage: ContextUsage): Promise<CompactionCard> {
    if (this.card) return this.card;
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
    return this.card;
  }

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
    this.currentText = currentText;
    if (usage.ratio < this.deps.config.compactionThresholdRatio)
      return { usage, injection: "" };

    return { usage, injection: compactionBlock(await this.ensureCard(currentText, usage)) };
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
   * Handle a model response length stop (`stopReason === "length"`), which is
   * distinct from input context exhaustion. The Run never fails: state is
   * compacted automatically and a task-visible warning is emitted. The
   * compaction card carries state into the next Run via the existing Continue
   * flow; there is no in-SDK re-prompt.
   */
  async handleOverflow(stop: string, usage: ContextUsage): Promise<boolean> {
    if (stop !== "length") return false;
    let card: CompactionCard | null = null;
    try {
      card = await this.ensureCard(this.currentText, usage);
    } catch (err) {
      logger.error("[context] auto compaction failed after response length stop", err);
    }
    this.deps.events.emit({
      scope: this.deps.scope,
      kind: "warning",
      summary: `Model response length limit reached (maxTokens=${this.deps.limits.maxTokens}); context compacted, task continues`,
      payload: {
        runId: this.deps.runId,
        reason: "response_length",
        stopReason: stop,
        ratio: usage.ratio,
        inputRatio: usage.ratio,
        contextWindow: usage.contextWindow,
        limitSource: this.deps.limits.source,
        compacted: card !== null,
        ...(card ? { memoryKey: card.memoryKey } : {}),
      },
    });
    return true;
  }
}
