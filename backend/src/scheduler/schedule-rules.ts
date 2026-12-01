import { CronExpressionParser } from "cron-parser";
import type { ScheduleRuleInput } from "../types.js";

export const MAX_OCCURRENCES_PER_RANGE = 5000;

const AT_TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

function requireCronFields(expression: string): string {
  const trimmed = expression.trim();
  const fields = trimmed.split(/\s+/);
  if (fields.length !== 5) {
    throw new Error("Cron expression must contain 5 fields (minute hour day month weekday)");
  }
  return trimmed;
}

function parseable(expression: string, timeZone: string): boolean {
  try {
    CronExpressionParser.parse(`0 ${expression}`, { tz: timeZone });
    return true;
  } catch {
    return false;
  }
}

/** Compile a stored rule into one or more 5-field cron expressions. */
export function compileRule(rule: ScheduleRuleInput): string[] {
  if (rule.mode === "cron") return [requireCronFields(rule.cron ?? "")];
  const form = rule.form;
  if (!form) throw new Error("Form rule is required");
  if (form.kind === "interval") {
    const minutes = form.everyMinutes;
    if (!minutes || minutes < 1 || minutes > 59) {
      throw new Error("everyMinutes must be between 1 and 59");
    }
    return [`*/${minutes} * * * *`];
  }
  const match = AT_TIME_PATTERN.exec(form.atTime ?? "");
  if (!match) throw new Error("atTime must use HH:mm");
  const [, hour, minute] = match;
  if (form.kind === "daily") return [`${minute} ${hour} * * *`];
  const weekdays = [...new Set(form.weekdays ?? [])].sort((a, b) => a - b);
  if (weekdays.length === 0) throw new Error("Select at least one weekday");
  return [`${minute} ${hour} * * ${weekdays.join(",")}`];
}

/** Validate and canonicalize an untrusted rule from the API or database. */
export function normalizeRule(input: unknown): ScheduleRuleInput {
  if (!input || typeof input !== "object") throw new Error("Rule is required");
  const raw = input as Record<string, unknown>;
  const mode = raw.mode;
  if (mode !== "form" && mode !== "cron") {
    throw new Error("Rule mode must be form or cron");
  }
  const timeZone = typeof raw.timeZone === "string" && raw.timeZone ? raw.timeZone : "UTC";
  if (!isValidTimeZone(timeZone)) throw new Error(`Unknown time zone: ${timeZone}`);

  if (mode === "cron") {
    const cron = requireCronFields(String(raw.cron ?? ""));
    if (!parseable(cron, timeZone)) throw new Error("Invalid cron expression");
    return { mode, timeZone, cron };
  }

  const rawForm = raw.form;
  if (!rawForm || typeof rawForm !== "object") throw new Error("Form rule is required");
  const form = rawForm as Record<string, unknown>;
  const kind = form.kind;
  if (kind === "daily") {
    const atTime = String(form.atTime ?? "");
    if (!AT_TIME_PATTERN.test(atTime)) throw new Error("atTime must use HH:mm");
    return { mode, timeZone, form: { kind, atTime } };
  }
  if (kind === "weekly") {
    const atTime = String(form.atTime ?? "");
    if (!AT_TIME_PATTERN.test(atTime)) throw new Error("atTime must use HH:mm");
    const weekdays = Array.isArray(form.weekdays)
      ? form.weekdays.map((value) => Number(value))
      : [];
    if (weekdays.length === 0 || weekdays.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) {
      throw new Error("weekdays must contain integers from 0 to 6");
    }
    return {
      mode,
      timeZone,
      form: { kind, atTime, weekdays: [...new Set(weekdays)].sort((a, b) => a - b) },
    };
  }
  if (kind === "interval") {
    const everyMinutes = Number(form.everyMinutes);
    if (!Number.isInteger(everyMinutes) || everyMinutes < 1 || everyMinutes > 59) {
      throw new Error("everyMinutes must be between 1 and 59");
    }
    return { mode, timeZone, form: { kind, everyMinutes } };
  }
  throw new Error("Unsupported form rule");
}

/** Expand a rule into UTC ISO timestamps within an inclusive range. */
export function expandOccurrences(
  rule: ScheduleRuleInput,
  fromIso: string,
  toIso: string,
  limit = MAX_OCCURRENCES_PER_RANGE,
): string[] {
  const from = Date.parse(fromIso);
  const to = Date.parse(toIso);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) return [];
  const expressions = compileRule(rule);
  const results = new Set<string>();
  for (const expression of expressions) {
    const iterator = CronExpressionParser.parse(`0 ${expression}`, {
      currentDate: new Date(from - 1000),
      tz: rule.timeZone,
    });
    while (results.size < limit) {
      const value = iterator.next().getTime();
      if (!Number.isFinite(value) || value > to) break;
      if (value < from) continue;
      results.add(new Date(value).toISOString());
    }
    if (results.size >= limit) break;
  }
  return [...results].sort();
}

export function nextRunAt(rule: ScheduleRuleInput, fromIso = new Date().toISOString()): string | null {
  const start = new Date(Date.parse(fromIso) + 1).toISOString();
  const horizon = new Date(Date.parse(fromIso) + 366 * 24 * 60 * 60 * 1000).toISOString();
  return expandOccurrences(rule, start, horizon, 1)[0] ?? null;
}
