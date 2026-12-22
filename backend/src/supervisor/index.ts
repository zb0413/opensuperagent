import type { Store } from "../storage/index.js";
import type { AppConfig } from "../config.js";
import type { EventBus } from "../events/bus.js";
import type { Run } from "../types.js";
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
    const now = Date.now();
    for (const run of await this.store.runs.listIncomplete()) {
      if (run.status !== "submitted") continue;
      const session = await this.store.sessions.get(run.sessionId);
      const owner = session?.owner ?? "system";
      // A long shell command pauses the run timeout clock: the model is
      // waiting on the operation, not stalled. Operation deadlines still apply.
      if (
        session &&
        (await this.store.operations.findActiveForTask(owner))
      )
        continue;
      const lastActivityAt = await this.lastActivityAt(run, owner);
      const idleMs = now - lastActivityAt;
      if (idleMs > maxMs) {
        logger.warn(
          `[supervisor] run ${run.id} idle ${Math.round(idleMs / 1000)}s exceeded max_turn_duration`,
        );
        if (session) {
          const handle = this.sessions.get(owner);
          await handle?.abort("max_turn_duration");
        }
        await this.store.runs.transition(run.id, "submitted", "aborted");
        emitTaskDiagnosticOnce(this.events, {
          key: `supervisor-abort:${run.id}`,
          scope: owner,
          kind: "error",
          summary: `任务执行超时：Run ${run.id} 已被监管程序中断，可在任务中重试。`,
          payload: { runId: run.id, reason: "max_turn_duration" },
        });
      }
    }
  }

  /**
   * Last activity heartbeat of a Run. Bookkeeping timestamps are refreshed on
   * token usage and transitions; the journal records assistant, tool and
   * operation activity while a model turn is still in flight. Measuring idle
   * time from the newest signal keeps long, productive turns from being
   * aborted just because the Run was created a while ago.
   */
  private async lastActivityAt(run: Run, scope: string): Promise<number> {
    const timestamps = [run.createdAt, run.updatedAt];
    const journalAt = await this.events.latestAt(scope);
    if (journalAt) timestamps.push(journalAt);
    const parsed = timestamps
      .map((value) => Date.parse(value))
      .filter((value) => Number.isFinite(value));
    return parsed.length ? Math.max(...parsed) : Date.parse(run.createdAt);
  }
}
