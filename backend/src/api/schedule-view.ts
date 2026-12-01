import { HttpError } from "../channels/http.js";
import { expandOccurrences, nextRunAt } from "../scheduler/schedule-rules.js";
import type { Store } from "../storage/index.js";
import type {
  ScheduledTask,
  ScheduleOccurrenceStatus,
  ScheduleRuleInput,
} from "../types.js";

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface ScheduleView {
  id: string;
  name: string;
  prompt: string;
  enabled: boolean;
  rule: ScheduleRuleInput;
  nextRunAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CalendarDayOccurrence {
  scheduleId: string;
  scheduleName: string;
  scheduledAt: string;
  status: ScheduleOccurrenceStatus;
  taskId: string | null;
  error: string | null;
}

export interface CalendarDayResponse {
  view: "day";
  date: string;
  timeZone: string;
  occurrences: CalendarDayOccurrence[];
}

export interface CalendarWeekResponse {
  view: "week";
  startDate: string;
  timeZone: string;
  days: { date: string; success: number; failed: number; planned: number }[];
}

interface DateParts {
  year: number;
  month: number;
  day: number;
}

function parseDate(value: string | null): DateParts {
  if (!value || !DATE_PATTERN.test(value)) {
    throw new HttpError(400, "date must be YYYY-MM-DD");
  }
  const [year, month, day] = value.split("-").map(Number);
  const utc = Date.UTC(year!, month! - 1, day!);
  const check = new Date(utc);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month! - 1 || check.getUTCDate() !== day) {
    throw new HttpError(400, "invalid date");
  }
  return { year: year!, month: month!, day: day! };
}

function formatDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function addDays(value: string, days: number): string {
  const { year, month, day } = parseDate(value);
  return formatDate(Date.UTC(year, month - 1, day) + days * DAY_MS);
}

function mondayOf(value: string): string {
  const { year, month, day } = parseDate(value);
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return addDays(value, -((weekday + 6) % 7));
}

function validateTimeZone(value: string | null): string {
  const timeZone = value || "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return timeZone;
  } catch {
    throw new HttpError(400, `unknown time zone: ${timeZone}`);
  }
}

function zoneOffsetMs(utcMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(utcMs));
  const values = new Map(
    parts.filter((p) => p.type !== "literal").map((p) => [p.type, p.value]),
  );
  const localAsUtc = Date.UTC(
    Number(values.get("year")),
    Number(values.get("month")) - 1,
    Number(values.get("day")),
    Number(values.get("hour")),
    Number(values.get("minute")),
    Number(values.get("second")),
  );
  return localAsUtc - utcMs;
}

function localMidnight(value: string, timeZone: string): number {
  const { year, month, day } = parseDate(value);
  const wallClock = Date.UTC(year, month - 1, day);
  let utc = wallClock;
  for (let i = 0; i < 2; i += 1) utc = wallClock - zoneOffsetMs(utc, timeZone);
  return utc;
}

function dayRange(value: string, timeZone: string): { from: string; to: string } {
  const start = localMidnight(value, timeZone);
  const end = localMidnight(addDays(value, 1), timeZone);
  return { from: new Date(start).toISOString(), to: new Date(end - 1).toISOString() };
}

function occurrenceKey(scheduleId: string, scheduledAt: string): string {
  return `${scheduleId}|${scheduledAt}`;
}

export function scheduleView(task: ScheduledTask): ScheduleView {
  return {
    id: task.id,
    name: task.name,
    prompt: task.prompt,
    enabled: task.enabled,
    rule: task.rule,
    nextRunAt: task.enabled ? nextRunAt(task.rule) : null,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  };
}

export async function listScheduleViews(store: Store): Promise<ScheduleView[]> {
  const tasks = await store.schedules.list();
  return tasks.map(scheduleView);
}

export async function buildDayCalendar(
  store: Store,
  date: string,
  timeZone: string,
): Promise<CalendarDayResponse> {
  parseDate(date);
  const zone = validateTimeZone(timeZone);
  const { from, to } = dayRange(date, zone);
  const [stored, schedules] = await Promise.all([
    store.scheduleOccurrences.listRange(from, to),
    store.schedules.list(),
  ]);
  const entries = new Map<string, CalendarDayOccurrence>();
  for (const schedule of schedules.filter((item) => item.enabled)) {
    for (const scheduledAt of expandOccurrences(schedule.rule, from, to)) {
      entries.set(occurrenceKey(schedule.id, scheduledAt), {
        scheduleId: schedule.id,
        scheduleName: schedule.name,
        scheduledAt,
        status: "pending",
        taskId: null,
        error: null,
      });
    }
  }
  for (const occurrence of stored) {
    entries.set(occurrenceKey(occurrence.scheduleId, occurrence.scheduledAt), {
      scheduleId: occurrence.scheduleId,
      scheduleName: occurrence.scheduleName,
      scheduledAt: occurrence.scheduledAt,
      status: occurrence.status,
      taskId: occurrence.taskId,
      error: occurrence.error,
    });
  }
  return {
    view: "day",
    date,
    timeZone: zone,
    occurrences: [...entries.values()].sort((a, b) =>
      a.scheduledAt.localeCompare(b.scheduledAt),
    ),
  };
}

export async function buildWeekCalendar(
  store: Store,
  date: string,
  timeZone: string,
): Promise<CalendarWeekResponse> {
  const zone = validateTimeZone(timeZone);
  const startDate = mondayOf(date);
  const ranges = Array.from({ length: 7 }, (_, index) => {
    const day = addDays(startDate, index);
    return { day, ...dayRange(day, zone) };
  });
  const [stored, schedules] = await Promise.all([
    store.scheduleOccurrences.listRange(ranges[0]!.from, ranges[6]!.to),
    store.schedules.list(),
  ]);
  const enabled = schedules.filter((item) => item.enabled);
  const days = ranges.map((range) => {
    const planned = new Set<string>();
    for (const schedule of enabled) {
      for (const scheduledAt of expandOccurrences(schedule.rule, range.from, range.to)) {
        planned.add(occurrenceKey(schedule.id, scheduledAt));
      }
    }
    let success = 0;
    let failed = 0;
    for (const occurrence of stored) {
      const at = Date.parse(occurrence.scheduledAt);
      if (at < Date.parse(range.from) || at > Date.parse(range.to)) continue;
      const key = occurrenceKey(occurrence.scheduleId, occurrence.scheduledAt);
      planned.add(key);
      if (occurrence.status === "success") success += 1;
      if (occurrence.status === "failed") failed += 1;
    }
    return { date: range.day, success, failed, planned: planned.size };
  });
  return { view: "week", startDate, timeZone: zone, days };
}
