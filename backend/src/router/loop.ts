import { readTriggerPayload, triggerText } from "../ingress/text.js";
import type { DataPaths } from "../paths.js";
import type { Store } from "../storage/index.js";
import type { AppConfig } from "../config.js";
import type { SessionManager } from "../session/manager.js";
import type { EventBus } from "../events/bus.js";
import type { InboxItem, TeamSpec, WorkerDefinitionSpec } from "../types.js";
import type { RouterTools } from "./tools.js";
import { buildRouterSystemPrompt, formatRouterBatch } from "./prompts.js";
import {
  buildWorkspaceEvidence,
  type WorkspaceEvidence,
} from "./workspace-context.js";
import {
  filterEnabledDefinitions,
  type WorkerPredicate,
} from "../worker/allowlist.js";
import { resolveRoleAgentType } from "../agent-type.js";
import { getRedactor } from "../logging/index.js";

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
      let remaining = autoDispatched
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
      const triage = await this.forwardToTeamTriage(
        remaining,
        defs,
        this.config.teams ?? [],
      );
      if (triage.attemptedItemIds.length > 0) {
        const attempted = new Set(triage.attemptedItemIds);
        remaining = remaining.filter((item) => !attempted.has(item.id));
        if (
          remaining.length === 0 &&
          !(await this.store.runs.findActive(session.id))
        )
          return true;
      }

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
        const evidenceCache = new Map<string, WorkspaceEvidence>();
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
            const continueFrom =
              typeof payload?.continueFromTaskId === "string"
                ? payload.continueFromTaskId
                : null;
            const sourceTask = continueFrom
              ? await this.store.tasks.get(continueFrom)
              : null;
            const continuation = sourceTask
              ? {
                  continueFromTaskId: sourceTask.id,
                  sourceTaskId: sourceTask.sourceTaskId || sourceTask.id,
                  parentTaskId: sourceTask.id,
                  traceId: String(sourceTask.traceId ?? ""),
                  targetDefinition: sourceTask.definition.id,
                }
              : null;
            let workspace: WorkspaceEvidence | null = null;
            if (!handoff && !continuation && this.paths) {
              const workingDir =
                typeof payload?.workingDir === "string" ? payload.workingDir : null;
              const linkedTask =
                (await this.store.tasks.findReservationByTrigger(t.id)) ??
                (await this.store.tasks.findTaskForTrigger(t.id));
              const taskId = linkedTask?.id ?? null;
              const cacheKey = `${taskId ?? "none"}:${workingDir?.trim() || "default"}`;
              workspace =
                evidenceCache.get(cacheKey) ??
                buildWorkspaceEvidence(this.paths, workingDir, taskId);
              evidenceCache.set(cacheKey, workspace);
              this.events?.emit({
                scope: "router",
                kind: "router.workspace_evidence",
                summary: `Workspace evidence for ${t.id}: ${workspace.files.length} files${workspace.truncated ? " (truncated)" : ""}`,
                payload: {
                  triggerId: t.id,
                  source: workspace.source,
                  fileCount: workspace.files.length,
                  keyDocumentCount: workspace.keyDocuments.length,
                  truncated: workspace.truncated,
                },
              });
            }
            return {
              triggerId: t.id,
              source: t.source,
              threadId: t.threadId,
              actorId: t.actorId,
              preview: this.paths ? triggerText(this.paths, t) : t.preview,
              workspace,
              continuation,
              handoff,
            };
          }),
        );
        return formatRouterBatch({
          openTasks: await this.store.tasks.listRoutableOpen(),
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
        await this.reconcile(batch.items.map((i) => i.triggerId), defs);
      }
      return true;
    } finally {
      this.running = false;
    }
  }

  /**
   * With a single team, forward new inputs directly to that team's triage so
   * the common case needs no Router LLM turn. With multiple teams, inputs are
   * left for the Router LLM to pick a team via `start_task({ team })`.
   * Handoffs keep their explicit target and are never re-triaged.
   */
  private async forwardToTeamTriage(
    items: InboxItem[],
    defs: WorkerDefinitionSpec[],
    teams: readonly TeamSpec[],
  ): Promise<{ forwarded: number; attemptedItemIds: string[] }> {
    const none = { forwarded: 0, attemptedItemIds: [] as string[] };
    if (!this.routerTools || items.length === 0 || teams.length !== 1) return none;
    const team = teams[0]!;
    if (!defs.some((definition) => definition.id === team.triage)) return none;

    const groups = new Map<
      string,
      {
        itemIds: string[];
        triggerIds: string[];
        primaryTriggerId: string;
        objective: string;
        continuation?: {
          sourceTaskId: string;
          parentTaskId: string;
          traceId: string;
          targetDefinition: string;
        };
      }
    >();
    for (const item of items) {
      const trigger = await this.store.triggers.get(item.triggerId);
      if (!trigger || trigger.source === "handoff") continue;
      const payload = this.paths ? readTriggerPayload(this.paths, trigger) : null;
      if (payload?.handoff && typeof payload.handoff === "object") continue;
      const key = trigger.threadId
        ? `thread:${trigger.threadId}`
        : `trigger:${trigger.id}`;
      const group = groups.get(key);
      if (group) {
        group.itemIds.push(item.id);
        group.triggerIds.push(trigger.id);
        continue;
      }
      const baseObjective =
        typeof payload?.text === "string" ? payload.text : trigger.preview;
      let continuation:
        | {
            sourceTaskId: string;
            parentTaskId: string;
            traceId: string;
            targetDefinition: string;
          }
        | undefined;
      const continueFrom =
        typeof payload?.continueFromTaskId === "string"
          ? payload.continueFromTaskId
          : null;
      if (continueFrom) {
        const source = await this.store.tasks.get(continueFrom);
        if (source) {
          continuation = {
            sourceTaskId: source.sourceTaskId || source.id,
            parentTaskId: source.id,
            traceId: source.traceId,
            targetDefinition: source.definition.id,
          };
        }
      }
      const objective = continuation
        ? [
            baseObjective,
            "",
            "## Continuation relay (system)",
            `This is a continuation of task ${continuation.parentTaskId} (worker ${continuation.targetDefinition}). Only relay it: do not re-classify, do not write files, and do not solve the work yourself.`,
            `Submit a result with handoff { "targetDefinition": ${JSON.stringify(continuation.targetDefinition)}, "relationKind": "continue", "autoDispatch": true, "objective": ${JSON.stringify(baseObjective)} } so the Router creates the child Task with the original lineage and artifacts.`,
          ].join("\n")
        : baseObjective;
      groups.set(key, {
        itemIds: [item.id],
        triggerIds: [trigger.id],
        primaryTriggerId: trigger.id,
        objective,
        continuation,
      });
    }

    let forwarded = 0;
    const attemptedItemIds: string[] = [];
    for (const [key, group] of groups) {
      attemptedItemIds.push(...group.itemIds);
      try {
        const created = await this.routerTools.startTask({
          sessionId: "router",
          toolCallId: `triage-forward:${team.id}:${key}`,
          runId: `triage-forward:${group.primaryTriggerId}`,
          triggerIds: group.triggerIds,
          team: team.id,
          definition: team.triage,
          objective: group.objective,
          sourceTaskId: group.continuation?.sourceTaskId,
          parentTaskId: group.continuation?.parentTaskId,
          traceId: group.continuation?.traceId,
        });
        await this.store.inbox.markDone(group.itemIds);
        for (const triggerId of group.triggerIds) {
          this.events?.emit({
            scope: "router",
            kind: "router.triage_forwarded",
            summary: `Forwarded ${triggerId} to team ${team.id} triage`,
            payload: {
              triggerId,
              taskId: created.taskId,
              created: created.created,
              teamId: team.id,
              definition: team.triage,
            },
          });
        }
        forwarded += group.triggerIds.length;
      } catch (error) {
        this.events?.emit({
          scope: "router",
          kind: "error",
          summary: `Team ${team.id} triage forwarding failed: ${getRedactor().error(error)}`,
          payload: { triggerIds: group.triggerIds },
        });
      }
    }
    await this.reconcile(
      [...groups.values()].flatMap((group) => group.triggerIds),
      defs,
    );
    return { forwarded, attemptedItemIds };
  }

  private async reconcile(
    triggerIds: string[],
    defs: WorkerDefinitionSpec[],
  ): Promise<void> {
    if (!this.routerTools || defs.length === 0) return;
    const triageIds = new Set(
      (this.config.teams ?? []).map((team) => team.triage).filter(Boolean),
    );
    const fallback = defs.find((def) => triageIds.has(def.id)) ?? defs[0]!;
    try {
      const result = await this.routerTools.reconcileReservations({
        triggerIds,
        fallbackDefinition: fallback,
      });
      for (const taskId of result.adopted) {
        this.events?.emit({
          scope: taskId,
          kind: "task.reservation_recovered",
          summary: `Initialized reserved task ${taskId} with a fallback worker`,
          payload: { taskId, reason: "router-inbox" },
        });
      }
    } catch (error) {
      this.events?.emit({
        scope: "router",
        kind: "error",
        summary: `Reservation reconciliation failed: ${getRedactor().error(error)}`,
        payload: { triggerIds },
      });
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
      const relationKind =
        typeof handoff.relationKind === "string"
          ? handoff.relationKind
          : undefined;
      const completionTeam =
        relationKind === "worker_completion"
          ? (this.config.teams ?? []).find((team) => team.triage === definition)
          : undefined;
      const copyArtifactsFrom =
        typeof handoff.continueFromTaskId === "string" && handoff.continueFromTaskId
          ? handoff.continueFromTaskId
          : typeof handoff.copyArtifactsFrom === "string" && handoff.copyArtifactsFrom
            ? handoff.copyArtifactsFrom
            : undefined;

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
              ...(completionTeam ? { team: completionTeam.id } : {}),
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
              copyArtifactsFrom,
            });
        await this.store.inbox.markDone([item.id]);
        this.events?.emit({
          scope: created.taskId,
          kind:
            relationKind === "worker_completion"
              ? "triage.completion_dispatched"
              : "reassign.dispatched",
          summary:
            relationKind === "worker_completion"
              ? `Dispatched worker completion notice ${trigger.id} to triage ${definition}`
              : `Automatically reassigned ${trigger.id} to ${definition}`,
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
          summary: `Automatic reassignment failed: ${getRedactor().error(error)}`,
          payload: { triggerId: trigger.id, targetDefinition: definition },
        });
      }
    }
    return dispatched;
  }
}
