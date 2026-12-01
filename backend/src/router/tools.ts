import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { WorkerPredicate } from "../worker/allowlist.js";
import type { Store } from "../storage/index.js";
import type { DataPaths } from "../paths.js";
import type { DeliveryService } from "../delivery/index.js";
import type { WorkspaceManager } from "../execution/workspace.js";
import { snapshotSkillsForTask } from "../catalog/index.js";
import type { Task, WorkerDefinitionSpec } from "../types.js";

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
  ) {}

  async listTasks(): Promise<Task[]> {
    return this.store.tasks.listOpen();
  }

  async readTask(taskId: string): Promise<Task | null> {
    return this.store.tasks.get(taskId);
  }

  async readTrigger(triggerId: string) {
    return this.store.triggers.get(triggerId);
  }

  async startTask(input: {
    sessionId: string;
    toolCallId: string;
    runId: string;
    triggerIds: string[];
    definition: string;
    objective: string;
    ownerId?: string;
  }): Promise<{ taskId: string; created: boolean }> {
    const existing = await this.store.toolActions.get(input.sessionId, input.toolCallId);
    if (existing) return existing.result as { taskId: string; created: boolean };

    for (const tid of input.triggerIds) {
      const prior = await this.findTaskForTrigger(tid);
      if (prior) {
        const result = { taskId: prior.id, created: false };
        await this.store.toolActions.recordOrGet({
          sessionId: input.sessionId,
          toolCallId: input.toolCallId,
          runId: input.runId,
          tool: "start_task",
          result,
        });
        return result;
      }
    }

    const def = await this.store.catalog.getDefinition(input.definition);
    const activeDefs = await this.store.catalog.listActiveDefinitions();
    if (!def || !activeDefs.some((d) => d.id === input.definition)) {
      throw new Error(`Unknown or inactive worker definition: ${input.definition}`);
    }
    if (!this.isWorkerEnabled(input.definition)) {
      throw new Error(`Worker definition disabled by config.works: ${input.definition}`);
    }

    const primaryTriggerId = input.triggerIds[0];
    if (!primaryTriggerId) throw new Error("start_task requires at least one triggerId");
    const primary = (await this.store.triggers.get(primaryTriggerId))!;

    const conversation = primary.threadId
      ? await this.store.tasks.findOpenByThread(primary.threadId)
      : [];
    const previous = conversation.length === 1 ? conversation[0] : undefined;
    if (previous && primary.createdAt <= previous.createdAt) {
      await this.store.transaction(async () => {
        for (const triggerId of input.triggerIds)
          await this.store.inbox.insertOrGet({ target: previous.id, triggerId });
        await this.store.toolActions.recordOrGet({
          sessionId: input.sessionId,
          toolCallId: input.toolCallId,
          runId: input.runId,
          tool: "start_task",
          result: { taskId: previous.id, created: false },
        });
      });
      return { taskId: previous.id, created: false };
    }

    const result = await this.store.transaction(async () => {
      const task = await this.createTaskRecord({
        ownerId: input.ownerId ?? primary.actorId ?? "owner",
        objective: input.objective,
        definition: def,
        originTriggerId: primaryTriggerId,
      });
      if (primary.threadId)
        await this.store.tasks.addSubscription(task.id, primary.threadId, "executor");
      for (const tid of input.triggerIds)
        await this.store.inbox.insertOrGet({ target: task.id, triggerId: tid });
      return { taskId: task.id, created: true };
    });

    await this.store.toolActions.recordOrGet({
      sessionId: input.sessionId,
      toolCallId: input.toolCallId,
      runId: input.runId,
      tool: "start_task",
      result,
    });
    return result;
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
      await this.store.transaction(async () => {
        await this.store.tasks.transition(task.id, task.status, "cancelled");
        await this.store.inbox.cancelPending(task.id);
        if (activeOp) {
          await this.store.operations.finish(
            activeOp.id,
            ["pending", "running"],
            "cancelled",
            null,
          );
        }
      });
      await this.onStop?.(task.id, activeOp?.id ?? null);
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
  }): Promise<Task> {
    const task = await this.store.tasks.insert({
      ownerId: input.ownerId,
      objective: input.objective,
      definition: input.definition,
      originTriggerId: input.originTriggerId,
      workspacePath: "pending",
      status: "pending",
    });

    const workspacePath = this.workspaces.ensureTaskWorkspace(task.id);
    mkdirSync(this.paths.taskSkills(task.id), { recursive: true });
    await snapshotSkillsForTask(
      this.store,
      input.definition.skills,
      this.paths.taskSkills(task.id),
    );
    await this.store.tasks.updateWorkspacePath(task.id, workspacePath);

    const eventsPath = this.paths.sessionEvents(task.id, "main");
    mkdirSync(dirname(eventsPath), { recursive: true });
    await this.store.sessions.ensure(task.id, eventsPath);

    return (await this.store.tasks.get(task.id))!;
  }

  private async findTaskForTrigger(triggerId: string): Promise<Task | null> {
    return this.store.tasks.findTaskForTrigger(triggerId);
  }
}
