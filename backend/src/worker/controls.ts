import type { Store } from "../storage/index.js";
import type { DeliveryService } from "../delivery/index.js";
import type { EventBus } from "../events/bus.js";
import { emitTaskDiagnosticOnce } from "../events/diagnostics.js";
import type { SubmitOutcome, WorkerDefinitionSpec } from "../types.js";

/** Application task controls. Generic tools execute in Pizza. */
export class WorkerControls {
  constructor(
    private readonly store: Store,
    private readonly delivery: DeliveryService,
    private readonly events: EventBus,
  ) {}

  async definition(taskId: string): Promise<WorkerDefinitionSpec> {
    const task = await this.store.tasks.get(taskId);
    if (!task) throw new Error("Task not found");
    if (this.store.tasks.isTerminal(task.status)) throw new Error("Task is closed");
    return task.definition;
  }

  async submitResult(input: {
    sessionId: string;
    toolCallId: string;
    runId: string;
    taskId: string;
    outcome: SubmitOutcome;
    notice: string;
    summary: string;
    artifacts?: string[];
    artifactTypes?: string[];
  }): Promise<{ ok: true; deliveryId?: string } | { ok: false; reason: string }> {
    const existing = await this.store.toolActions.get(
      input.sessionId,
      input.toolCallId,
    );
    if (existing) {
      return existing.result as
        | { ok: true; deliveryId?: string }
        | { ok: false; reason: string };
    }

    const task = await this.store.tasks.get(input.taskId);
    if (!task || this.store.tasks.isTerminal(task.status)) {
      const result = { ok: false as const, reason: "task not open" };
      await this.store.toolActions.recordOrGet({
        sessionId: input.sessionId,
        toolCallId: input.toolCallId,
        runId: input.runId,
        tool: "submit_result",
        result,
      });
      return result;
    }

    if (input.outcome === "completed") {
      const busy = await this.store.operations.findActiveForTask(input.taskId);
      if (busy) {
        const result = {
          ok: false as const,
          reason: `command still running: ${busy.id}`,
        };
        await this.store.toolActions.recordOrGet({
          sessionId: input.sessionId,
          toolCallId: input.toolCallId,
          runId: input.runId,
          tool: "submit_result",
          result,
        });
        emitTaskDiagnosticOnce(this.events, {
          key: `submit-blocked:${input.taskId}:${input.toolCallId}`,
          scope: input.taskId,
          kind: "error",
          summary: `任务结果未提交：后台命令 ${busy.id} 仍在运行，请等待完成或取消后再重试。`,
          payload: { runId: input.runId, operationId: busy.id, reason: result.reason },
        });
        return result;
      }
      const pending = await this.store.inbox.listPending(input.taskId);
      if (pending.length > 0) {
        const result = {
          ok: false as const,
          reason: `pending inbox items: ${pending.length}`,
        };
        await this.store.toolActions.recordOrGet({
          sessionId: input.sessionId,
          toolCallId: input.toolCallId,
          runId: input.runId,
          tool: "submit_result",
          result,
        });
        emitTaskDiagnosticOnce(this.events, {
          key: `submit-blocked:${input.taskId}:${input.toolCallId}`,
          scope: input.taskId,
          kind: "error",
          summary: `任务结果未提交：仍有 ${pending.length} 条输入待处理，模型需重新提交结果。`,
          payload: { runId: input.runId, count: pending.length, reason: result.reason },
        });
        return result;
      }
    }

    const taskResult = {
      outcome: input.outcome,
      notice: input.notice,
      summary: input.summary,
      artifacts: input.artifacts,
      artifactTypes: input.artifactTypes,
    };
    const status =
      input.outcome === "needs_input"
        ? "waiting"
        : input.outcome === "failed"
          ? "failed"
          : "completed";

    const delivery = await this.store.transaction(async () => {
      await this.store.tasks.complete(
        task.id,
        ["pending", "active", "waiting"],
        status === "waiting" ? "waiting" : status,
        taskResult,
      );
      const origin = await this.store.triggers.get(task.originTriggerId);
      const channel = origin?.source === "console" ? "console" : (origin?.source ?? "console");
      const target = origin?.threadId ?? task.originTriggerId;
      return this.delivery.enqueue({
        channel,
        target,
        content: input.notice,
        idempotencyKey: `submit:${input.sessionId}:${input.toolCallId}`,
      });
    });

    const result = { ok: true as const, deliveryId: delivery.id };
    await this.store.toolActions.recordOrGet({
      sessionId: input.sessionId,
      toolCallId: input.toolCallId,
      runId: input.runId,
      tool: "submit_result",
      result,
    });
    return result;
  }
}
