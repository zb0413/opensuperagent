import type {
  CalendarDayOccurrence,
  CalendarDayResponse,
  CalendarWeekResponse,
  ScheduleOccurrenceStatus,
  ScheduleRuleInput,
  ScheduleView,
} from "../../frontend/src/api";
import type { ChatState } from "./aichat-state";

interface StoredOccurrence extends CalendarDayOccurrence {
  occurrenceId: string;
  triggerId: string | null;
}

export interface RunResult {
  occurrenceId: string;
  scheduledAt: string;
  triggerId: string;
}

const SEED_SCHEDULES: Array<Omit<ScheduleView, "createdAt" | "updatedAt">> = [
  {
    id: "schedule-e2e-0001",
    name: "Daily health check",
    prompt: "Review open pull requests and summarize risks",
    enabled: true,
    rule: {
      mode: "form",
      timeZone: "UTC",
      form: { kind: "daily", atTime: "09:00" },
    },
    nextRunAt: "2026-01-02T09:00:00.000Z",
  },
  {
    id: "schedule-e2e-0002",
    name: "Weekly summary",
    prompt: "Summarize the work of the week",
    enabled: true,
    rule: {
      mode: "form",
      timeZone: "UTC",
      form: { kind: "weekly", atTime: "08:30", weekdays: [1, 3, 5] },
    },
    nextRunAt: "2026-01-05T08:30:00.000Z",
  },
  {
    id: "schedule-e2e-0003",
    name: "Nightly cleanup",
    prompt: "Clean temporary artifacts",
    enabled: true,
    rule: { mode: "cron", timeZone: "UTC", cron: "0 2 * * *" },
    nextRunAt: "2026-01-03T02:00:00.000Z",
  },
  {
    id: "schedule-e2e-0004",
    name: "Paused archive",
    prompt: "Archive stale tasks",
    enabled: false,
    rule: {
      mode: "form",
      timeZone: "UTC",
      form: { kind: "interval", everyMinutes: 30 },
    },
    nextRunAt: null,
  },
];

export class ScheduleState {
  private schedules: ScheduleView[] = [];
  private runOccurrences: StoredOccurrence[] = [];
  private scheduleSeq = 4;
  private occurrenceSeq = 0;
  private runSeq = 0;

  constructor(private readonly chat: ChatState, private readonly today: string) {
    const createdAt = `${today}T00:00:00.000Z`;
    this.schedules = SEED_SCHEDULES.map((schedule) => ({
      ...JSON.parse(JSON.stringify(schedule)),
      nextRunAt: schedule.nextRunAt
        ? `${today}${schedule.nextRunAt.slice(10)}`
        : null,
      createdAt,
      updatedAt: createdAt,
    })) as ScheduleView[];

    this.seedOccurrence("schedule-e2e-0001", "Daily health check", "01:00", "success", "task-e2e-0001");
    this.seedOccurrence("schedule-e2e-0001", "Daily health check", "02:00", "failed", null, "Worker timed out");
    this.seedOccurrence("schedule-e2e-0002", "Weekly summary", "03:00", "skipped", null);
    this.seedOccurrence("schedule-e2e-0003", "Nightly cleanup", "04:00", "pending", null);
    this.seedOccurrence("schedule-e2e-0004", "Paused archive", "05:00", "running", "task-e2e-0001");
  }

  list(): ScheduleView[] {
    return JSON.parse(JSON.stringify(this.schedules)) as ScheduleView[];
  }

  preview(rule: ScheduleRuleInput): string[] {
    const base = new Date();
    base.setSeconds(0, 0);
    return Array.from({ length: 5 }, (_, index) =>
      new Date(base.getTime() + (index + 1) * 15 * 60_000).toISOString(),
    );
  }

  create(input: {
    name: string;
    prompt: string;
    rule: ScheduleRuleInput;
    enabled?: boolean;
  }): ScheduleView {
    const at = new Date().toISOString();
    const schedule: ScheduleView = {
      id: `schedule-e2e-${String(++this.scheduleSeq).padStart(4, "0")}`,
      name: input.name,
      prompt: input.prompt,
      rule: input.rule,
      enabled: input.enabled ?? true,
      nextRunAt: this.preview(input.rule)[0] ?? null,
      createdAt: at,
      updatedAt: at,
    };
    this.schedules.push(schedule);
    return schedule;
  }

  update(id: string, patch: Partial<ScheduleView>): ScheduleView {
    const schedule = this.requireSchedule(id);
    Object.assign(schedule, patch, { updatedAt: new Date().toISOString() });
    return schedule;
  }

  setEnabled(id: string, enabled: boolean): ScheduleView {
    return this.update(id, { enabled });
  }

  remove(id: string): void {
    this.schedules = this.schedules.filter((schedule) => schedule.id !== id);
  }

  stats(): { active: boolean; enabled: number; total: number; running: number; nextRunAt: string | null } {
    const enabled = this.schedules.filter((schedule) => schedule.enabled);
    const nextRunAt = enabled
      .map((schedule) => schedule.nextRunAt)
      .filter((value): value is string => !!value)
      .sort()[0] ?? null;
    return {
      active: true,
      enabled: enabled.length,
      total: this.schedules.length,
      running: this.runOccurrences.filter((item) => item.status === "running").length,
      nextRunAt,
    };
  }

  runNow(scheduleId: string): RunResult {
    const schedule = this.requireSchedule(scheduleId);
    const at = new Date();
    at.setSeconds(0, 0);
    const scheduledAt = at.toISOString();
    const existing = this.runOccurrences.find(
      (item) => item.scheduleId === scheduleId && item.scheduledAt === scheduledAt,
    );
    if (existing?.triggerId) {
      return {
        occurrenceId: existing.occurrenceId,
        scheduledAt,
        triggerId: existing.triggerId,
      };
    }

    const triggerId = `trigger-schedule-e2e-${String(++this.runSeq).padStart(4, "0")}`;
    const task = this.chat.registerScheduledTask({
      triggerId,
      objective: schedule.prompt,
    });
    const occurrence: StoredOccurrence = {
      occurrenceId: `occurrence-e2e-${String(++this.occurrenceSeq).padStart(4, "0")}`,
      scheduleId: schedule.id,
      scheduleName: schedule.name,
      scheduledAt,
      status: "running",
      taskId: task.id,
      error: null,
      triggerId,
    };
    this.runOccurrences.push(occurrence);
    return {
      occurrenceId: occurrence.occurrenceId,
      scheduledAt,
      triggerId,
    };
  }

  reserve(scheduleId: string, scheduledAt: string): RunResult {
    const schedule = this.requireSchedule(scheduleId);
    const existing = this.runOccurrences.find(
      (item) => item.scheduleId === scheduleId && item.scheduledAt === scheduledAt,
    );
    if (existing?.triggerId) {
      return {
        occurrenceId: existing.occurrenceId,
        scheduledAt,
        triggerId: existing.triggerId,
      };
    }
    const triggerId = `trigger-schedule-e2e-${String(++this.runSeq).padStart(4, "0")}`;
    const task = this.chat.registerScheduledTask({
      triggerId,
      objective: schedule.prompt,
    });
    this.runOccurrences.push({
      occurrenceId: `occurrence-e2e-${String(++this.occurrenceSeq).padStart(4, "0")}`,
      scheduleId: schedule.id,
      scheduleName: schedule.name,
      scheduledAt,
      status: "pending",
      taskId: task.id,
      error: null,
      triggerId,
    });
    return { occurrenceId: this.runOccurrences[this.runOccurrences.length - 1]!.occurrenceId, scheduledAt, triggerId };
  }

  setStatus(
    occurrenceId: string,
    status: ScheduleOccurrenceStatus,
    error: string | null = null,
  ): void {
    const occurrence = this.runOccurrences.find(
      (item) => item.occurrenceId === occurrenceId,
    );
    if (!occurrence) throw new Error(`Unknown occurrence: ${occurrenceId}`);
    occurrence.status = status;
    occurrence.error = error;
    if (status === "success" && occurrence.taskId) {
      this.chat.completeTask(
        occurrence.taskId,
        `${occurrence.scheduleName} completed successfully`,
      );
    }
  }

  occurrences(): StoredOccurrence[] {
    return JSON.parse(JSON.stringify(this.runOccurrences)) as StoredOccurrence[];
  }

  calendarDay(date: string): CalendarDayResponse {
    return {
      view: "day",
      date,
      timeZone: "UTC",
      occurrences: this.runOccurrences
        .filter((item) => this.localDateOf(item.scheduledAt) === date)
        .sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt))
        .map((item) => this.toCalendarOccurrence(item)),
    };
  }

  calendarWeek(date: string): CalendarWeekResponse {
    const end = new Date(`${date}T00:00:00.000`);
    const days = Array.from({ length: 7 }, (_, index) => {
      const dayDate = new Date(
        end.getFullYear(),
        end.getMonth(),
        end.getDate() - (6 - index),
      );
      const day = dayDate.toLocaleDateString("en-CA");
      const items = this.runOccurrences.filter(
        (item) => this.localDateOf(item.scheduledAt) === day,
      );
      return {
        date: day,
        success: items.filter((item) => item.status === "success").length,
        failed: items.filter((item) => item.status === "failed").length,
        planned: items.length,
      };
    });
    return { view: "week", startDate: days[0]!.date, timeZone: "UTC", days };
  }

  private seedOccurrence(
    scheduleId: string,
    scheduleName: string,
    at: string,
    status: ScheduleOccurrenceStatus,
    taskId: string | null,
    error: string | null = null,
  ): void {
    this.runOccurrences.push({
      occurrenceId: `occurrence-e2e-${String(++this.occurrenceSeq).padStart(4, "0")}`,
      scheduleId,
      scheduleName,
      scheduledAt: `${this.today}T${at}:00.000`,
      status,
      taskId,
      error,
      triggerId: taskId ? `trigger-seed-${this.occurrenceSeq}` : null,
    });
  }

  /** Calendar date of an occurrence in the runtime's local time zone. */
  private localDateOf(scheduledAt: string): string {
    return new Date(scheduledAt).toLocaleDateString("en-CA");
  }

  private toCalendarOccurrence(item: StoredOccurrence): CalendarDayOccurrence {
    return {
      scheduleId: item.scheduleId,
      scheduleName: item.scheduleName,
      scheduledAt: item.scheduledAt,
      status: item.status,
      taskId: item.taskId,
      error: item.error,
    };
  }

  private requireSchedule(id: string): ScheduleView {
    const schedule = this.schedules.find((item) => item.id === id);
    if (!schedule) throw new Error(`Unknown schedule: ${id}`);
    return schedule;
  }
}
