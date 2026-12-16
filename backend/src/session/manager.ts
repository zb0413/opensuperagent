import { mkdirSync, existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { dirname } from "node:path";
import type { Store } from "../storage/index.js";
import type { DataPaths } from "../paths.js";
import type {
  SessionRow,
  Run,
  InboxItem,
  AgentType,
  WorkerDefinitionSpec,
} from "../types.js";
import { TaggingStore } from "./tagging-store.js";

export interface SessionFacadeHandle {
  session: SessionRow;
  tagging: TaggingStore | null;
  prompt(text: string): Promise<void>;
  abort(reason?: string): Promise<void>;
  close(): Promise<void>;
}

export type FacadeFactory = (input: {
  session: SessionRow;
  cwd?: string;
  systemPrompt?: string;
  model?: string;
  definition?: WorkerDefinitionSpec;
  agentType?: AgentType;
}) => Promise<SessionFacadeHandle>;

export class SessionManager {
  private readonly facades = new Map<string, SessionFacadeHandle>();

  constructor(
    private readonly store: Store,
    private readonly paths: DataPaths,
    private readonly facadeFactory: FacadeFactory,
  ) {}

  async ensureSession(owner: string): Promise<SessionRow> {
    const eventsPath = this.paths.sessionEvents(owner, "main");
    mkdirSync(dirname(eventsPath), { recursive: true });
    return this.store.sessions.ensure(owner, eventsPath);
  }

  async open(
    owner: string,
    opts?: {
      cwd?: string;
      systemPrompt?: string;
      model?: string;
      definition?: WorkerDefinitionSpec;
      agentType?: AgentType;
    },
  ): Promise<SessionFacadeHandle> {
    const existing = this.facades.get(owner);
    if (existing) return existing;

    const session = await this.ensureSession(owner);
    const handle = await this.facadeFactory({
      session,
      cwd: opts?.cwd,
      systemPrompt: opts?.systemPrompt,
      model: opts?.model,
      definition: opts?.definition,
      agentType: opts?.agentType,
    });
    this.facades.set(owner, handle);
    return handle;
  }

  get(owner: string): SessionFacadeHandle | undefined {
    return this.facades.get(owner);
  }

  async isIdle(owner: string): Promise<boolean> {
    const session = await this.store.sessions.getByOwner(owner);
    if (!session) return true;
    return (await this.store.runs.findActive(session.id))?.status !== "submitted";
  }

  async beginRun(
    owner: string,
    formatPrompt: (items: InboxItem[]) => string | Promise<string>,
  ): Promise<{ run: Run; items: InboxItem[]; promptText: string } | null> {
    if (!(await this.isIdle(owner))) return null;
    const session = await this.ensureSession(owner);
    return this.store.transaction(async () => {
      const existing = await this.store.runs.findActive(session.id);
      if (existing?.status === "submitted") return null;
      if (existing?.status === "pending") {
        const items = await this.store.inbox.listAccepted(existing.id);
        if (!items.length) return null;
        return { run: existing, items, promptText: await formatPrompt(items) };
      }
      const pending = await this.store.inbox.listPending(owner);
      if (pending.length === 0) return null;

      const run = await this.store.runs.create(session.id);
      await this.store.inbox.bindToRun(pending.map((i) => i.id), run.id);
      const promptText = await formatPrompt(pending);
      return { run, items: pending, promptText };
    });
  }

  async recoverIncomplete(): Promise<number> {
    const incomplete = await this.store.runs.listIncomplete();
    for (const run of incomplete) {
      const session = (await this.store.sessions.get(run.sessionId))!;
      const agentReceipt = await this.store.agentReceipts.get(run.id);
      const receipt =
        agentReceipt?.status === "completed"
          ? { completed: true, aborted: false, failed: false }
          : agentReceipt?.status === "aborted"
            ? { completed: true, aborted: true, failed: false }
            : agentReceipt?.status === "failed"
              ? { completed: true, aborted: false, failed: true }
              : readPizzaReceipt(session, run.id);
      await this.store.transaction(async () => {
        const accepted = (await this.store.inbox.listAccepted(run.id)).map((item) => item.id);
        const task =
          session.owner === "router" ? null : await this.store.tasks.get(session.owner);
        if (receipt?.completed) {
          await this.store.runs.transition(
            run.id,
            run.status,
            receipt.failed ? "failed" : receipt.aborted ? "aborted" : "completed",
          );
          await this.store.inbox.markDone(accepted);
        } else if (
          !receipt &&
          accepted.length &&
          (!task || !this.store.tasks.isTerminal(task.status))
        ) {
          await this.store.runs.transition(run.id, run.status, "pending");
        } else {
          await this.store.runs.transition(run.id, run.status, "failed");
          await this.store.inbox.markDone(accepted);
          if (receipt && (!task || !this.store.tasks.isTerminal(task.status))) {
            const actions = await this.store.toolActions.listByRun(run.id);
            const externalId = `run-recovery:${run.id}`;
            const trigger =
              (await this.store.triggers.findByExternal("system", externalId)) ??
              (await this.store.triggers.insert({
                source: "system",
                externalId,
                threadId: null,
                actorId: "system",
                payloadRef: `run:${run.id}`,
                preview: `Resume interrupted Run ${run.id}. Original inputs and tool results are in the session history. Inspect workspace and current Tasks before continuing; do not repeat committed side effects. Committed application actions: ${JSON.stringify(actions)}.`,
                status: "routed",
              }));
            await this.store.inbox.insertOrGet({
              target: session.owner,
              triggerId: trigger.id,
            });
          }
        }
      });
    }
    return incomplete.length;
  }

  async closeAll(): Promise<void> {
    for (const handle of this.facades.values()) {
      await handle.close();
    }
    this.facades.clear();
  }
}

/** Read the immutable receipt before SDK startup compensation can alter the log. */
function readPizzaReceipt(
  session: SessionRow,
  runId: string,
): { completed: boolean; aborted: boolean; failed: boolean } | null {
  if (!existsSync(session.eventsPath)) return null;
  const db = new DatabaseSync(session.eventsPath, { readOnly: true });
  try {
    if (
      !db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type='table' AND name='events'",
        )
        .get()
    )
      return null;
    const receipt = db
      .prepare(
        "SELECT sequence FROM events WHERE type='USER_MESSAGE' AND thread_id=? AND idempotency_key=?",
      )
      .get(session.id, `run:${runId}`);
    if (!receipt) return null;
    const completion = db
      .prepare(
        "SELECT sequence,payload_json FROM events WHERE type='AGENT_TURN_COMPLETED' AND thread_id=? AND sequence>? ORDER BY sequence LIMIT 1",
      )
      .get(session.id, receipt.sequence!);
    const reason = completion
      ? JSON.parse(String(completion.payload_json)).reason
      : undefined;
    const lastMessage = completion
      ? db
          .prepare(
            "SELECT payload_json FROM events WHERE type='AGENT_MESSAGE_END' AND thread_id=? AND sequence>? AND sequence<? ORDER BY sequence DESC LIMIT 1",
          )
          .get(session.id, receipt.sequence!, completion.sequence!)
      : null;
    const stop = lastMessage
      ? JSON.parse(String(lastMessage.payload_json)).stop_reason
      : undefined;
    return {
      completed: !!completion,
      // A `length` stop is a non-blocking response-length limit: ContextRun
      // auto-compacts and records a warning, so the run is not failed.
      failed:
        ["error", "loop_detected"].includes(reason) || stop === "error",
      aborted: reason === "aborted",
    };
  } finally {
    db.close();
  }
}
