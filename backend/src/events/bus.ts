import type { Store } from "../storage/index.js";
import { newId, nowIso } from "../ids.js";
import { createRedactor, logger, type Redactor } from "../logging/index.js";

export interface JournalEvent {
  id: string;
  scope: string;
  kind: string;
  summary: string;
  payload: unknown;
  createdAt: string;
}

type Listener = (event: JournalEvent) => void;

/** In-process event bus + durable journal for Console timeline / SSE. */
export class EventBus {
  private listeners = new Set<Listener>();
  private journalQueue: Promise<void> = Promise.resolve();
  private pending = new Map<string, JournalEvent>();

  constructor(
    private readonly store: Store,
    private readonly redactor: Redactor = createRedactor(),
  ) {}

  on(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(input: {
    scope: string;
    kind: string;
    summary: string;
    payload?: unknown;
  }): JournalEvent {
    const event: JournalEvent = {
      id: newId("evt"),
      scope: this.redactor.text(input.scope),
      kind: this.redactor.text(input.kind),
      summary: this.redactor.text(input.summary),
      payload: this.redactor.value(input.payload ?? null),
      createdAt: nowIso(),
    };
    this.pending.set(event.id, event);
    this.journalQueue = this.journalQueue.then(async () => {
      try {
        await this.store.journal.emit({
          scope: event.scope,
          kind: event.kind,
          summary: event.summary,
          payload: event.payload,
        });
      } catch (err) {
        logger.error("[events] journal write failed", err);
      } finally {
        this.pending.delete(event.id);
      }
    });
    for (const l of this.listeners) {
      try {
        l(event);
      } catch (err) {
        logger.error("[events] listener failed", err);
      }
    }
    return event;
  }

  async latestAt(scope: string, kind = ""): Promise<string | null> {
    const persisted = await this.store.journal.list({ scope, kind, limit: 1 });
    const queued = [...this.pending.values()]
      .filter((event) => event.scope === scope && (!kind || event.kind === kind))
      .map((event) => event.createdAt)
      .sort()
      .at(-1);
    const latest = [persisted[0]?.createdAt, queued].filter(Boolean).sort();
    return latest.at(-1) ?? null;
  }

  async list(scope?: string, limit = 200): Promise<JournalEvent[]> {
    const rows = await this.store.journal.list({ scope, limit });
    const persisted = rows.map((r) => ({
      id: r.id,
      scope: r.scope,
      kind: r.kind,
      summary: r.summary,
      payload: JSON.parse(r.payload) as unknown,
      createdAt: r.createdAt,
    }));
    const queued = [...this.pending.values()].filter(
      (event) => !scope || event.scope === scope,
    );
    return [...persisted, ...queued]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }
}
