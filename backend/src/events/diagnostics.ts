import type { EventBus, JournalEvent } from "./bus.js";

const MAX_DIAGNOSTIC_KEYS = 1000;
const emitted = new WeakMap<EventBus, Map<string, number>>();

export interface TaskDiagnosticInput {
  key: string;
  scope: string;
  kind: string;
  summary: string;
  payload?: unknown;
}

/** Emit a task-visible diagnostic at most once per event bus and key. */
export function emitTaskDiagnosticOnce(
  events: EventBus,
  input: TaskDiagnosticInput,
): JournalEvent | null {
  let seen = emitted.get(events);
  if (!seen) {
    seen = new Map<string, number>();
    emitted.set(events, seen);
  }
  if (seen.has(input.key)) return null;
  if (seen.size >= MAX_DIAGNOSTIC_KEYS) {
    const oldest = seen.keys().next().value;
    if (oldest !== undefined) seen.delete(oldest);
  }
  seen.set(input.key, Date.now());
  return events.emit({
    scope: input.scope,
    kind: input.kind,
    summary: input.summary,
    payload: input.payload,
  });
}
