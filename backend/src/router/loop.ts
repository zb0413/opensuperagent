import { readTriggerPayload, triggerText } from "../ingress/text.js";
import type { DataPaths } from "../paths.js";
import type { Store } from "../storage/index.js";
import type { AppConfig } from "../config.js";
import type { SessionManager } from "../session/manager.js";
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
  ) {}

  async tick(): Promise<boolean> {
    if (this.running) return false;
    if (!(await this.sessions.isIdle("router"))) return false;

    const pending = await this.store.inbox.listPending("router");
    const session = await this.sessions.ensureSession("router");
    if (
      pending.length === 0 &&
      !(await this.store.runs.findActive(session.id))
    )
      return false;

    this.running = true;
    try {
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
}
