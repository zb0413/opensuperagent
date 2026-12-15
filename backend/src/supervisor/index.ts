import type { Store } from "../storage/index.js";
import type { AppConfig } from "../config.js";
import type { EventBus } from "../events/bus.js";
import { emitTaskDiagnosticOnce } from "../events/diagnostics.js";
import type { SessionManager } from "../session/manager.js";
import { currentClient } from "../storage/client.js";
import { logger } from "../logging/index.js";

/**
 * In-process supervisor — runs on an interval.
 */
export class Supervisor {
  private timer: NodeJS.Timeout | null = null;
  private consecutiveDbFailures = 0;

  constructor(
    private readonly store: Store,
    private readonly config: AppConfig,
    private readonly sessions: SessionManager,
    private readonly events: EventBus,
  ) {}

  start(): void {
    if (this.timer) return;
    const ms = this.config.supervisor.interval_sec * 1000;
    this.timer = setInterval(() => {
      void this.check();
    }, ms);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async check(): Promise<void> {
    try {
      await currentClient().session.count();
      this.consecutiveDbFailures = 0;
    } catch (err) {
      this.consecutiveDbFailures += 1;
      logger.error("[supervisor] db write/read failure", err);
      if (this.consecutiveDbFailures >= 3) {
        logger.error("[supervisor] exiting for systemd restart");
        process.exit(1);
      }
      return;
    }

    const maxMs = this.config.supervisor.max_turn_duration_sec * 1000;
    for (const run of await this.store.runs.listIncomplete()) {
      if (run.status !== "submitted") continue;
      const age = Date.now() - Date.parse(run.createdAt);
      if (age > maxMs) {
        logger.warn(`[supervisor] run ${run.id} exceeded max_turn_duration`);
        const session = await this.store.sessions.get(run.sessionId);
        if (session) {
          const handle = this.sessions.get(session.owner);
          await handle?.abort("max_turn_duration");
        }
        await this.store.runs.transition(run.id, "submitted", "aborted");
        emitTaskDiagnosticOnce(this.events, {
          key: `supervisor-abort:${run.id}`,
          scope: session?.owner ?? "system",
          kind: "error",
          summary: `任务执行超时：Run ${run.id} 已被监管程序中断，可在任务中重试。`,
          payload: { runId: run.id, reason: "max_turn_duration" },
        });
      }
    }
  }
}
