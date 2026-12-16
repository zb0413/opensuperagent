import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AppConfig } from "../config.js";
import type { DataPaths } from "../paths.js";
import type { Store } from "../storage/index.js";
import type { IngressInput, Trigger } from "../types.js";
import { newId } from "../ids.js";
import { decideRoute, type RouteDecision } from "./route.js";

export { decideRoute, type RouteDecision } from "./route.js";

export interface IngressResult {
  trigger: Trigger;
  duplicate: boolean;
  decision: RouteDecision | null;
  inboxItemId: string | null;
  inboxItemIds: string[];
  /** Task reserved synchronously when a new console goal is accepted. */
  taskId?: string;
}

export class Ingress {
  constructor(
    private readonly store: Store,
    private readonly paths: DataPaths,
    private readonly config: AppConfig,
    private readonly sourceAllowed?: (source: string) => boolean,
  ) {}

  async accept(input: IngressInput): Promise<IngressResult> {
    if (!this.isSourceAllowed(input.source)) {
      return this.ignore(input, "source not in config.sources");
    }

    if (
      input.externalId &&
      (await this.store.deliveries.hasExternalMessageId(input.externalId))
    ) {
      return this.ignore(input, "echo of outbound message");
    }

    const existing = await this.store.triggers.findByExternal(
      input.source,
      input.externalId,
    );
    if (existing) {
      if (input.threadId)
        await this.store.threads.ensure({
          id: input.threadId,
          source: input.source,
          externalKey: input.threadId,
        });
      return {
        trigger: existing,
        duplicate: true,
        decision: null,
        inboxItemId: null,
        inboxItemIds: [],
      };
    }

    return this.store.transaction(async () => {
      const payloadRef = this.writePayload(input);
      if (input.taskId && !input.control) await this.store.tasks.retry(input.taskId);
      const decision = await decideRoute(this.store, {
        taskId: input.taskId,
        threadId: input.threadId,
        control: input.control,
        forceRouter: input.forceRouter,
      });

      const trigger = await this.store.triggers.insert({
        source: input.source,
        externalId: input.externalId,
        threadId: input.threadId,
        actorId: input.actorId,
        payloadRef,
        preview: input.preview,
        status: "routed",
      });
      let threadSeq: number | null = null;
      if (input.threadId) {
        await this.store.threads.ensure({
          id: input.threadId,
          source: input.source,
          externalKey: input.threadId,
        });
        const event = await this.store.threads.appendEvent({
          threadId: input.threadId,
          triggerId: trigger.id,
          kind: "trigger",
          summary: input.preview.slice(0, 240),
          payloadRef,
        });
        threadSeq = event.seq;
      }

      if (decision.kind === "control") {
        return {
          trigger,
          duplicate: false,
          decision,
          inboxItemId: null,
          inboxItemIds: [],
        };
      }

      const executors =
        decision.kind === "task"
          ? [decision.taskId]
          : decision.kind === "tasks"
            ? decision.taskIds
            : ["router"];
      const observers = decision.observerTaskIds ?? [];
      const itemResults = await Promise.all([
        ...executors.map((target) =>
          this.store.inbox.insertOrGet({ target, triggerId: trigger.id, steer: input.steer }),
        ),
        ...observers.map((target) =>
          this.store.inbox.insertOrGet({ target, triggerId: trigger.id, mode: "observe" }),
        ),
      ]);
      const items = itemResults.map((r) => r.item);
      if (threadSeq !== null && input.threadId) {
        for (const target of [...executors, ...observers]) {
          if (target !== "router")
            await this.store.tasks.advanceCursor(target, input.threadId, threadSeq);
        }
      }
      return {
        trigger,
        duplicate: false,
        decision,
        inboxItemId: items[0]?.id ?? null,
        inboxItemIds: items.map((item) => item.id),
      };
    });
  }

  private ignore(input: IngressInput, reason: string): Promise<IngressResult> {
    return this.store.transaction(async () => {
      const existing = await this.store.triggers.findByExternal(
        input.source,
        input.externalId,
      );
      if (existing) {
        return {
          trigger: existing,
          duplicate: true,
          decision: { kind: "ignore", reason },
          inboxItemId: null,
          inboxItemIds: [],
        };
      }
      const payloadRef = this.writePayload(input);
      const trigger = await this.store.triggers.insert({
        source: input.source,
        externalId: input.externalId,
        threadId: input.threadId,
        actorId: input.actorId,
        payloadRef,
        preview: input.preview,
        status: "ignored",
      });
      return {
        trigger,
        duplicate: false,
        decision: { kind: "ignore", reason },
        inboxItemId: null,
        inboxItemIds: [],
      };
    });
  }

  private isSourceAllowed(source: string): boolean {
    return this.sourceAllowed
      ? this.sourceAllowed(source)
      : this.config.sources.some((s) => s.source === source);
  }

  private writePayload(input: IngressInput): string {
    mkdirSync(this.paths.blobs, { recursive: true });
    const ref = `${newId("blob")}.json`;
    writeFileSync(
      join(this.paths.blobs, ref),
      JSON.stringify(input.payload ?? { preview: input.preview }, null, 2),
    );
    return ref;
  }
}
