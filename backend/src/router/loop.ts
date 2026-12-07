import { readTriggerPayload, triggerText } from "../ingress/text.js";
import type { DataPaths } from "../paths.js";
import type { Store } from "../storage/index.js";
import type { AppConfig } from "../config.js";
import type { SessionManager } from "../session/manager.js";
import type { EventBus } from "../events/bus.js";
import type { InboxItem } from "../types.js";
import type { RouterTools } from "./tools.js";
import { buildRouterSystemPrompt, formatRouterBatch } from "./prompts.js";
import {
  filterEnabledDefinitions,
  type WorkerPredicate,
} from "../worker/allowlist.js";
import { resolveRoleAgentType } from "../agent-type.js";

/** Router turn loop. */
export class RouterLoop {
  private running = false;

  constructor(
    private readonly store: Store,
    private readonly sessions: SessionManager,
    private readonly config: AppConfig,
    private readonly paths?: DataPaths,
    private readonly isWorkerEnabled: WorkerPredicate = () => true,
    private readonly routerTools?: RouterTools,
    private readonly events?: EventBus,
  ) {}

  async tick(): Promise<boolean> {
    if (this.running) return false;
    if (!(await this.sessions.isIdle("router"))) return false;

    this.running = true;
    try {
      const pending = await this.store.inbox.listPending("router");
      const autoDispatched = await this.dispatchAutomaticHandoffs(pending);
      const remaining = autoDispatched
        ? await this.store.inbox.listPending("router")
        : pending;
      const session = await this.sessions.ensureSession("router");
      if (
        remaining.length === 0 &&
        !(await this.store.runs.findActive(session.id))
      )
        return autoDispatched > 0;

      const defs = filterEnabledDefinitions(
        this.isWorkerEnabled,
        await this.store.catalog.listActiveDefinitions(),
      );
      const systemPrompt = buildRouterSystemPrompt(this.config, defs);
      const handle = await this.sessions.open("router", {
        systemPrompt,
        model: this.config.router.model ?? this.config.models.router,
        agentType: resolveRoleAgentType(
          this.config.router.agent_type,
          this.config.supervisor.agent_type,
        ),
      });

      const batch = await this.sessions.beginRun("router", async (items) => {
        const enriched = await Promise.all(
          items.map(async (i) => {
            const t = (await this.store.triggers.get(i.triggerId))!;
            const payload = this.paths ? readTriggerPayload(this.paths, t) : null;
            const raw = payload?.handoff;
            const handoff =
              raw && typeof raw === "object"
                ? {
                    sourceTaskId: String(
                      (raw as Record<string, unknown>).sourceTaskId ?? "",
                    ),
                    parentTaskId: String(
                      (raw as Record<string, unknown>).parentTaskId ?? "",
                    ),
                    traceId: String((raw as Record<string, unknown>).traceId ?? ""),
                    targetDefinition: String(
                      (raw as Record<string, unknown>).targetDefinition ?? "",
                    ),
                  }
                : null;
            return {
              triggerId: t.id,
              source: t.source,
              threadId: t.threadId,
              actorId: t.actorId,
              preview: this.paths ? triggerText(this.paths, t) : t.preview,
              handoff,
            };
          }),
        );
        return formatRouterBatch({
          openTasks: await this.store.tasks.listOpen(),
          items: enriched,
        });
      });
      if (!batch) return false;

      await this.store.runs.transition(batch.run.id, "pending", "submitted");
      try {
        await handle.prompt(batch.promptText);
      } catch (error) {
        await this.store.runs.transition(batch.run.id, "submitted", "failed");
        throw error;
      } finally {
        if ((await this.store.runs.get(batch.run.id))?.status === "submitted") {
          await this.store.runs.transition(batch.run.id, "submitted", "completed");
        }
        await this.store.inbox.markDone(batch.items.map((i) => i.id));
      }
      return true;
    } finally {
      this.running = false;
    }
  }

  /** Deterministically dispatch worker handoffs that requested autoDispatch. */
  private async dispatchAutomaticHandoffs(items: InboxItem[]): Promise<number> {
    if (!this.routerTools) return 0;
    let dispatched = 0;
    for (const item of items) {
      const trigger = await this.store.triggers.get(item.triggerId);
      if (!trigger) continue;
      const payload = this.paths ? readTriggerPayload(this.paths, trigger) : null;
      const raw = payload?.handoff;
      if (!raw || typeof raw !== "object") continue;
      const handoff = raw as Record<string, unknown>;
      if (handoff.autoDispatch !== true) continue;
      const definition =
        typeof handoff.targetDefinition === "string"
          ? handoff.targetDefinition.trim()
          : "";
      if (!definition) continue;

      const toolCallId = `auto-dispatch:${trigger.id}`;
      try {
        const prior = await this.store.toolActions.get("router", toolCallId);
        const created = prior
          ? (prior.result as { taskId: string; created: boolean })
          : await this.routerTools.startTask({
              sessionId: "router",
              toolCallId,
              runId: `auto-dispatch:${trigger.id}`,
              triggerIds: [trigger.id],
              definition,
              objective:
                typeof payload?.text === "string" ? payload.text : trigger.preview,
              sourceTaskId:
                typeof handoff.sourceTaskId === "string" && handoff.sourceTaskId
                  ? handoff.sourceTaskId
                  : null,
              parentTaskId:
                typeof handoff.parentTaskId === "string" && handoff.parentTaskId
                  ? handoff.parentTaskId
                  : null,
              traceId:
                typeof handoff.traceId === "string" && handoff.traceId
                  ? handoff.traceId
                  : undefined,
              handoffTriggerId: trigger.id,
            });
        await this.store.inbox.markDone([item.id]);
        this.events?.emit({
          scope: created.taskId,
          kind: "reassign.dispatched",
          summary: `Automatically reassigned ${trigger.id} to ${definition}`,
          payload: {
            triggerId: trigger.id,
            sourceTaskId: handoff.sourceTaskId ?? null,
            parentTaskId: handoff.parentTaskId ?? null,
            traceId: handoff.traceId ?? null,
            targetTaskId: created.taskId,
            targetDefinition: definition,
            relationKind: handoff.relationKind ?? "reassign",
            created: created.created,
          },
        });
        dispatched++;
      } catch (error) {
        this.events?.emit({
          scope: "router",
          kind: "error",
          summary: `Automatic reassignment failed: ${error instanceof Error ? error.message : String(error)}`,
          payload: { triggerId: trigger.id, targetDefinition: definition },
        });
      }
    }
    return dispatched;
  }
}
