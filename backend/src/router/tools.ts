import type { WorkerPredicate } from "../worker/allowlist.js";
import type { Store } from "../storage/index.js";
import type { DataPaths } from "../paths.js";
import type { DeliveryService } from "../delivery/index.js";
import type { GoalWorkspaceService } from "../execution/goal-workspace.js";
import type { WorkspaceManager } from "../execution/workspace.js";
import { createTaskForTrigger } from "../tasks/create.js";
import { isReservation } from "../tasks/reservation.js";
import { readTriggerPayload } from "../ingress/text.js";
import { isPendingToolAction } from "../storage/repos/tool-actions.js";
import { TRIAGE_CORE_PROMPT } from "../triage/prompts.js";
import type { Task, TeamSpec, ToolAction, WorkerDefinitionSpec } from "../types.js";

const STALE_CLAIM_MS = 60_000;
const CLAIM_WAIT_INTERVAL_MS = 50;
const CLAIM_WAIT_TIMEOUT_MS = 60_000;

type StartTaskResult = { taskId: string; created: boolean };

/** Router side-effecting tools, idempotent via tool_actions. */
export class RouterTools {
  constructor(
    private readonly store: Store,
    private readonly paths: DataPaths,
    private readonly delivery: DeliveryService,
    private readonly workspaces: WorkspaceManager,
    private readonly onStop?: (
      taskId: string,
      operationId: string | null,
    ) => void | Promise<void>,
    private readonly isWorkerEnabled: WorkerPredicate = () => true,
    private readonly goalWorkspaces?: GoalWorkspaceService,
    private readonly teams: readonly TeamSpec[] = [],
  ) {}

  async listTasks(): Promise<Task[]> {
    return this.store.tasks.listRoutableOpen();
  }

  async readTask(taskId: string): Promise<Task | null> {
    const task = await this.store.tasks.get(taskId);
    return task && !isReservation(task) ? task : null;
  }

  async readTrigger(triggerId: string) {
    return this.store.triggers.get(triggerId);
  }

  async startTask(input: {
    sessionId: string;
    toolCallId: string;
    runId: string;
    triggerIds: string[];
    /** Team id; when supplied, definition defaults to that team's triage. */
    team?: string;
    definition?: string;
    objective: string;
    ownerId?: string;
    sourceTaskId?: string | null;
    parentTaskId?: string | null;
    traceId?: string;
    handoffTriggerId?: string | null;
    /** Task whose completed artifacts must be copied into the new workspace. */
    copyArtifactsFrom?: string;
  }): Promise<StartTaskResult> {
    // Claim the tool call before any expensive work. The unique key on
    // tool_actions serializes concurrent callers even across processes.
    const claim = await this.claimStartTask(input);
    if (!claim.created) {
      const result = claim.action.result as StartTaskResult | undefined;
      if (result && typeof result.taskId === "string") return result;
      return this.waitForClaimedTask(input);
    }

    try {
      for (const tid of input.triggerIds) {
        const prior = await this.findTaskForTrigger(tid);
        if (prior) {
          const result: StartTaskResult = { taskId: prior.id, created: false };
          await this.store.toolActions.settle(
            input.sessionId,
            input.toolCallId,
            result,
          );
          return result;
        }
      }

      const team = input.team
        ? this.teams.find((candidate) => candidate.id === input.team)
        : undefined;
      if (input.team && !team)
        throw new Error(`Unknown team: ${input.team}`);
      const definitionId = input.definition ?? team?.triage;
      if (!definitionId)
        throw new Error("start_task requires a definition or a team");
      if (team && !team.workers.includes(definitionId))
        throw new Error(
          `Worker "${definitionId}" is not a member of team "${team.id}"`,
        );

      const def = await this.store.catalog.getDefinition(definitionId);
      const activeDefs = await this.store.catalog.listActiveDefinitions();
      if (!def || !activeDefs.some((d) => d.id === definitionId)) {
        throw new Error(`Unknown or inactive worker definition: ${definitionId}`);
      }
      if (!this.isWorkerEnabled(definitionId)) {
        throw new Error(
          `Worker definition not enabled by team workers: ${definitionId}`,
        );
      }
      // Snapshot the shared triage core prompt and team scope into the triage
      // definition so every team gets the same dispatch/completion rules while
      // second-level dispatch only considers members of the selected team.
      const scopedDef: WorkerDefinitionSpec =
        team && definitionId === team.triage
          ? {
              ...def,
              systemPrompt: [
                def.systemPrompt,
                TRIAGE_CORE_PROMPT,
                `Team scope (id=${team.id}): only dispatch to these workers: ${team.workers.filter((id) => id !== team.triage).join(", ")}. Never dispatch outside this team.`,
              ].join("\n\n"),
            }
          : def;

      const primaryTriggerId = input.triggerIds[0];
      if (!primaryTriggerId) throw new Error("start_task requires at least one triggerId");
      const primary = (await this.store.triggers.get(primaryTriggerId))!;

      const payload = readTriggerPayload(this.paths, primary);
      const workingDir =
        typeof payload?.workingDir === "string" && payload.workingDir.trim()
          ? payload.workingDir.trim()
          : null;
      const handoff =
        payload?.handoff && typeof payload.handoff === "object"
          ? (payload.handoff as Record<string, unknown>)
          : null;
      const lineage = {
        sourceTaskId:
          input.sourceTaskId ??
          (typeof handoff?.sourceTaskId === "string" ? handoff.sourceTaskId : null),
        parentTaskId:
          input.parentTaskId ??
          (typeof handoff?.parentTaskId === "string" ? handoff.parentTaskId : null),
        traceId:
          input.traceId ??
          (typeof handoff?.traceId === "string" ? handoff.traceId : undefined),
        handoffTriggerId:
          input.handoffTriggerId ?? (handoff ? primary.id : null),
        handoffArtifactPath:
          handoff && typeof handoff.artifactPath === "string"
            ? handoff.artifactPath
            : null,
        copyArtifactsFrom:
          input.copyArtifactsFrom ??
          (handoff && typeof handoff.continueFromTaskId === "string"
            ? handoff.continueFromTaskId
            : handoff && typeof handoff.copyArtifactsFrom === "string"
              ? handoff.copyArtifactsFrom
              : null),
      };

      const conversation = !handoff && primary.threadId
        ? await this.store.tasks.findOpenByThread(primary.threadId)
        : [];
      const previous = conversation.length === 1 ? conversation[0] : undefined;
      if (previous && primary.createdAt <= previous.createdAt) {
        await this.store.transaction(async () => {
          for (const triggerId of input.triggerIds)
            await this.store.inbox.insertOrGet({ target: previous.id, triggerId });
        });
        const result: StartTaskResult = { taskId: previous.id, created: false };
        await this.store.toolActions.settle(
          input.sessionId,
          input.toolCallId,
          result,
        );
        return result;
      }

      const objective =
        handoff && typeof payload?.text === "string" ? payload.text : input.objective;
      const reserved = await this.store.tasks.findReservationByTrigger(
        primaryTriggerId,
      );
      const result = await this.store.transaction(async () => {
        const task = await this.createTaskRecord({
          ownerId: input.ownerId ?? primary.actorId ?? "owner",
          objective,
          definition: scopedDef,
          originTriggerId: primaryTriggerId,
          ...lineage,
          workingDir,
          ...(reserved ? { adoptTaskId: reserved.id } : {}),
        });
        if (primary.threadId)
          await this.store.tasks.addSubscription(task.id, primary.threadId, "executor");
        for (const tid of input.triggerIds)
          await this.store.inbox.insertOrGet({ target: task.id, triggerId: tid });
        return {
          taskId: task.id,
          created: !reserved,
        } satisfies StartTaskResult;
      });

      await this.store.toolActions.settle(
        input.sessionId,
        input.toolCallId,
        result,
      );
      return result;
    } catch (error) {
      await this.store.toolActions
        .release(input.sessionId, input.toolCallId)
        .catch(() => {});
      throw error;
    }
  }

  /** Reconcile reservations left over from one Router batch. */
  async reconcileReservations(input: {
    triggerIds: string[];
    fallbackDefinition: WorkerDefinitionSpec;
  }): Promise<{ adopted: string[]; cancelled: string[] }> {
    return this.processReservations({
      triggerIds: input.triggerIds,
      fallbackDefinition: input.fallbackDefinition,
      includeCancelled: false,
    });
  }

  /** Recovery entry for stuck or cancelled reservations. */
  async recoverReservations(input: {
    taskIds?: string[];
    fallbackDefinition: WorkerDefinitionSpec;
  }): Promise<{ adopted: string[]; cancelled: string[] }> {
    return this.processReservations({
      taskIds: input.taskIds,
      fallbackDefinition: input.fallbackDefinition,
      includeCancelled: true,
    });
  }

  private async processReservations(input: {
    triggerIds?: string[];
    taskIds?: string[];
    fallbackDefinition: WorkerDefinitionSpec;
    includeCancelled: boolean;
  }): Promise<{ adopted: string[]; cancelled: string[] }> {
    let reservations = await this.store.tasks.listReservations(input.triggerIds);
    if (input.taskIds?.length) {
      const wanted = new Set(input.taskIds);
      reservations = reservations.filter((task) => wanted.has(task.id));
    }
    const result = { adopted: [] as string[], cancelled: [] as string[] };
    for (const reservation of reservations) {
      if (reservation.status === "cancelled") {
        if (!input.includeCancelled) continue;
        await this.store.tasks.reopenReservation(reservation.id);
      }
      const cancelled = await this.store.tasks.cancelIdleReservations([
        reservation.originTriggerId,
      ]);
      if (cancelled > 0) {
        result.cancelled.push(reservation.id);
        continue;
      }

      const trigger = await this.store.triggers.get(reservation.originTriggerId);
      const payload = trigger ? readTriggerPayload(this.paths, trigger) : null;
      const objective =
        typeof payload?.text === "string" && payload.text.trim()
          ? payload.text.trim()
          : reservation.objective;
      const workingDir =
        typeof payload?.workingDir === "string" && payload.workingDir.trim()
          ? payload.workingDir.trim()
          : null;
      await this.store.transaction(async () => {
        const task = await this.createTaskRecord({
          ownerId: reservation.ownerId,
          objective,
          definition: input.fallbackDefinition,
          originTriggerId: reservation.originTriggerId,
          traceId: reservation.traceId,
          workingDir,
          adoptTaskId: reservation.id,
        });
        if (trigger?.threadId)
          await this.store.tasks.addSubscription(task.id, trigger.threadId, "executor");
      });
      result.adopted.push(reservation.id);
    }
    return result;
  }

  private async claimStartTask(input: {
    sessionId: string;
    toolCallId: string;
    runId: string;
  }): Promise<{ action: ToolAction; created: boolean }> {
    const claimInput = {
      sessionId: input.sessionId,
      toolCallId: input.toolCallId,
      runId: input.runId,
      tool: "start_task",
    };
    let claim = await this.store.toolActions.claim(claimInput);
    if (!claim.created && isPendingToolAction(claim.action)) {
      const age = Date.now() - Date.parse(claim.action.createdAt);
      if (Number.isFinite(age) && age > STALE_CLAIM_MS) {
        await this.store.toolActions.release(input.sessionId, input.toolCallId);
        claim = await this.store.toolActions.claim(claimInput);
      }
    }
    return claim;
  }

  private async waitForClaimedTask(input: {
    sessionId: string;
    toolCallId: string;
    triggerIds: string[];
  }): Promise<StartTaskResult> {
    const deadline = Date.now() + CLAIM_WAIT_TIMEOUT_MS;
    while (true) {
      const action = await this.store.toolActions.get(
        input.sessionId,
        input.toolCallId,
      );
      if (!action) {
        throw new Error(`start_task claim ${input.toolCallId} was released`);
      }
      if (!isPendingToolAction(action)) {
        const result = action.result as StartTaskResult | undefined;
        if (result && typeof result.taskId === "string") return result;
        throw new Error(`Invalid start_task result for ${input.toolCallId}`);
      }

      for (const tid of input.triggerIds) {
        const prior = await this.findTaskForTrigger(tid);
        if (prior) {
          const result: StartTaskResult = { taskId: prior.id, created: false };
          await this.store.toolActions.settle(
            input.sessionId,
            input.toolCallId,
            result,
          );
          return result;
        }
      }
      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for start_task ${input.toolCallId}`);
      }
      await new Promise((resolve) => setTimeout(resolve, CLAIM_WAIT_INTERVAL_MS));
    }
  }

  async sendToTask(input: {
    sessionId: string;
    toolCallId: string;
    runId: string;
    taskId: string;
    triggerIds: string[];
    steer?: boolean;
  }): Promise<{ ok: boolean; reason?: string }> {
    const existing = await this.store.toolActions.get(input.sessionId, input.toolCallId);
    if (existing) return existing.result as { ok: boolean; reason?: string };

    const task = await this.store.tasks.get(input.taskId);
    if (!task || this.store.tasks.isTerminal(task.status)) {
      const result = { ok: false, reason: "task not open" };
      await this.store.toolActions.recordOrGet({
        sessionId: input.sessionId,
        toolCallId: input.toolCallId,
        runId: input.runId,
        tool: "send_to_task",
        result,
      });
      return result;
    }
    if (isReservation(task)) {
      const result = {
        ok: false,
        reason:
          "task is not initialized; dispatch the trigger with start_task so a worker is assigned",
      };
      await this.store.toolActions.recordOrGet({
        sessionId: input.sessionId,
        toolCallId: input.toolCallId,
        runId: input.runId,
        tool: "send_to_task",
        result,
      });
      return result;
    }

    await this.store.transaction(async () => {
      for (const tid of input.triggerIds) {
        await this.store.inbox.insertOrGet({
          target: task.id,
          triggerId: tid,
          steer: input.steer,
        });
        const trigger = await this.store.triggers.get(tid);
        if (trigger?.threadId)
          await this.store.tasks.addSubscription(task.id, trigger.threadId, "executor");
      }
    });

    const result = { ok: true };
    await this.store.toolActions.recordOrGet({
      sessionId: input.sessionId,
      toolCallId: input.toolCallId,
      runId: input.runId,
      tool: "send_to_task",
      result,
    });
    return result;
  }

  async stopTask(input: {
    sessionId: string;
    toolCallId: string;
    runId: string;
    taskId: string;
  }): Promise<{ ok: boolean }> {
    const existing = await this.store.toolActions.get(input.sessionId, input.toolCallId);
    if (existing) return existing.result as { ok: boolean };

    const task = await this.store.tasks.get(input.taskId);
    if (task && !this.store.tasks.isTerminal(task.status)) {
      const activeOp = await this.store.operations.findActiveForTask(task.id);
      const changed = await this.store.transaction(async () => {
        const transitioned = await this.store.tasks.transition(
          task.id,
          task.status,
          "cancelled",
        );
        if (!transitioned) return false;
        await this.store.inbox.cancelPending(task.id);
        if (activeOp) {
          await this.store.operations.finish(
            activeOp.id,
            ["pending", "running"],
            "cancelled",
            null,
          );
        }
        return true;
      });
      // Only a real cancellation may notify watchers; a concurrently settled
      // task must keep its own outcome.
      if (changed) await this.onStop?.(task.id, activeOp?.id ?? null);
    }

    const result = { ok: true };
    await this.store.toolActions.recordOrGet({
      sessionId: input.sessionId,
      toolCallId: input.toolCallId,
      runId: input.runId,
      tool: "stop_task",
      result,
    });
    return result;
  }

  async reply(input: {
    sessionId: string;
    toolCallId: string;
    runId: string;
    triggerId: string;
    content: string;
  }): Promise<{ deliveryId: string }> {
    const existing = await this.store.toolActions.get(input.sessionId, input.toolCallId);
    if (existing) return existing.result as { deliveryId: string };

    const trigger = (await this.store.triggers.get(input.triggerId))!;
    const delivery = await this.delivery.enqueue({
      channel: trigger.source === "console" ? "console" : trigger.source,
      target: trigger.threadId ?? trigger.id,
      content: input.content,
      idempotencyKey: `reply:${trigger.id}`,
    });

    const result = { deliveryId: delivery.id };
    await this.store.toolActions.recordOrGet({
      sessionId: input.sessionId,
      toolCallId: input.toolCallId,
      runId: input.runId,
      tool: "reply",
      result,
    });
    return result;
  }

  private async createTaskRecord(input: {
    ownerId: string;
    objective: string;
    definition: WorkerDefinitionSpec;
    originTriggerId: string;
    sourceTaskId?: string | null;
    parentTaskId?: string | null;
    traceId?: string;
    handoffTriggerId?: string | null;
    handoffArtifactPath?: string | null;
    copyArtifactsFrom?: string | null;
    workingDir?: string | null;
    adoptTaskId?: string;
  }): Promise<Task> {
    return createTaskForTrigger({
      store: this.store,
      paths: this.paths,
      workspaces: this.workspaces,
      goalWorkspaces: this.goalWorkspaces,
      ...input,
    });
  }

  private async findTaskForTrigger(triggerId: string): Promise<Task | null> {
    return this.store.tasks.findTaskForTrigger(triggerId);
  }
}
