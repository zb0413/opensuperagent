import type { Redactor } from "./redactor.js";

type ConsoleSink = Pick<Console, "error" | "warn" | "info" | "debug" | "log">;

export interface SafeLogger {
  error(...parts: unknown[]): void;
  warn(...parts: unknown[]): void;
  info(...parts: unknown[]): void;
  debug(...parts: unknown[]): void;
  log(...parts: unknown[]): void;
}

function formatPart(part: unknown, redactor: Redactor): string {
  if (part instanceof Error) return redactor.error(part);
  if (typeof part === "string") return redactor.text(part);
  const sanitized = redactor.value(part);
  if (sanitized === undefined) return "undefined";
  if (typeof sanitized === "object") {
    try {
      return JSON.stringify(sanitized);
    } catch {
      return String(sanitized);
    }
  }
  return redactor.text(String(sanitized));
}

/** Lightweight console wrapper: every argument is sanitized before output. */
export function createSafeLogger(
  redactor: Redactor,
  sink: ConsoleSink = console,
): SafeLogger {
  const emit = (level: keyof ConsoleSink, parts: unknown[]): void => {
    const write = sink[level] as (...args: string[]) => void;
    write(...parts.map((part) => formatPart(part, redactor)));
  };
  return {
    error: (...parts) => emit("error", parts),
    warn: (...parts) => emit("warn", parts),
    info: (...parts) => emit("info", parts),
    debug: (...parts) => emit("debug", parts),
    log: (...parts) => emit("log", parts),
  };
}
