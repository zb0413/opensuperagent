import { expandOccurrences } from "./schedule-rules.js";
import type { IngressResult } from "../ingress/index.js";
import type { Store } from "../storage/index.js";
import { logger } from "../logging/index.js";

const SCAN_INTERVAL_MS = 1000;
const LOOKBACK_MS = 24 * 60 * 60 * 1000;
const TRIGGER_WINDOW_MS = 10 * 60 * 1000;
const MAX_OCCURRENCES_PER_SCAN = 200;
const ORPHAN_TIMEOUT_MS = 30 * 60 * 1000;

export interface ScheduledSubmitInput {
  scheduleId: string;
  scheduledAt: string;
  text: string;
}

export type ScheduledSubmit = (input: ScheduledSubmitInput) => Promise<IngressResult>;

/** In-process scheduler. Occurrence uniqueness in the database guarantees idempotency. */
export class Scheduler {
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;

  constructor(
    private readonly store: Store,
    private readonly submit: ScheduledSubmit,
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, SCAN_INTERVAL_MS);
    this.timer.unref();
    void this.tick();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async tick(now = new Date()): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      await this.reconcile(now);
      const from = new Date(now.getTime() - LOOKBACK_MS).toISOString();
      const to = now.toISOString();
      for (const schedule of await this.store.schedules.listEnabled()) {
        const times = expandOccurrences(schedule.rule, from, to).slice(-MAX_OCCURRENCES_PER_SCAN);
        for (const scheduledAt of times) {
          const occurrence = await this.store.scheduleOccurrences.reserve({
            scheduleId: schedule.id,
            scheduledAt,
          });
          if (!occurrence) continue;
          if (now.getTime() - Date.parse(scheduledAt) > TRIGGER_WINDOW_MS) {
            await this.store.scheduleOccurrences.finish(
              occurrence.id,
              "skipped",
              "missed trigger window",
            );
            continue;
          }
          try {
            const result = await this.submit({
              scheduleId: schedule.id,
              scheduledAt,
              text: schedule.prompt,
            });
            await this.store.scheduleOccurrences.attachTask(occurrence.id, result.trigger.id);
            logger.info(
              `[scheduler] triggered schedule=${schedule.id} at=${scheduledAt} trigger=${result.trigger.id}`,
            );
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            await this.store.scheduleOccurrences.finish(occurrence.id, "failed", message);
            logger.error(
              `[scheduler] trigger failed schedule=${schedule.id} at=${scheduledAt}`,
              error,
            );
          }
        }
      }
    } catch (error) {
      logger.error("[scheduler] scan failed", error);
    } finally {
      this.ticking = false;
    }
  }

  private async reconcile(now: Date): Promise<void> {
    for (const occurrence of await this.store.scheduleOccurrences.listRunning()) {
      if (!occurrence.triggerId) continue;
      const task = await this.store.tasks.findTaskForTrigger(occurrence.triggerId);
      if (task) {
        if (!occurrence.taskId) {
          await this.store.scheduleOccurrences.attachTask(
            occurrence.id,
            occurrence.triggerId,
            task.id,
          );
        }
        if (task.status === "completed") {
          await this.store.scheduleOccurrences.finish(occurrence.id, "success");
        } else if (task.status === "failed" || task.status === "cancelled") {
          await this.store.scheduleOccurrences.finish(
            occurrence.id,
            "failed",
            task.result?.summary ?? `task ${task.status}`,
          );
        }
        continue;
      }
      if (now.getTime() - Date.parse(occurrence.scheduledAt) > ORPHAN_TIMEOUT_MS) {
        await this.store.scheduleOccurrences.finish(
          occurrence.id,
          "failed",
          "task was not created by router",
        );
      }
    }
  }
}
