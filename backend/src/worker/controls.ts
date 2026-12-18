import type { Store } from "../storage/index.js";
import type { DeliveryService } from "../delivery/index.js";
import type { EventBus } from "../events/bus.js";
import { emitTaskDiagnosticOnce } from "../events/diagnostics.js";
import { normalizeTaskQuestions } from "../tasks/questions.js";
import { getRedactor } from "../logging/index.js";
import type {
  HandoffDirective,
  SubmitOutcome,
  TaskQuestion,
  WorkerDefinitionSpec,
} from "../types.js";

export interface HandoffCallbackInput {
  taskId: string;
  directive: HandoffDirective;
  outcome: SubmitOutcome;
}

/** Called once a task reached a terminal outcome. */
export interface TaskSettledInput {
  taskId: string;
  outcome: "completed" | "failed" | "cancelled";
  definitionId: string;
}

/** Called when a worker task finishes, so the team triage can be notified. */
export interface WorkerCompletionInput {
  taskId: string;
  outcome: "completed" | "failed";
  definitionId: string;
}

/** Application task controls. Generic tools execute in Pizza. */
export class WorkerControls {
  constructor(
    private readonly store: Store,
    private readonly delivery: DeliveryService,
    private readonly events: EventBus,
    private readonly onHandoff?: (input: HandoffCallbackInput) => Promise<void> | void,
    private readonly onTaskSettled?: (
      input: TaskSettledInput,
    ) => Promise<void> | void,
    private readonly onWorkerCompletion?: (
      input: WorkerCompletionInput,
    ) => Promise<void> | void,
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
    questions?: TaskQuestion[];
    handoff?: HandoffDirective;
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

    const normalizedQuestions = normalizeTaskQuestions({
      questions: input.questions,
      notice: input.notice,
      summary: input.summary,
    });
    const persistQuestions = input.outcome === "needs_input" || !!input.questions?.length;
    const taskResult = {
      outcome: input.outcome,
      notice: input.notice,
      summary: input.summary,
      artifacts: input.artifacts,
      artifactTypes: input.artifactTypes,
      ...(persistQuestions ? { questions: normalizedQuestions } : {}),
      ...(input.handoff ? { handoff: input.handoff } : {}),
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
    if (
      input.handoff &&
      (input.outcome === "completed" ||
        (input.outcome === "failed" && input.handoff.autoDispatch === true)) &&
      this.onHandoff
    ) {
      try {
        await this.onHandoff({
          taskId: task.id,
          directive: input.handoff,
          outcome: input.outcome,
        });
      } catch (error) {
        this.events.emit({
          scope: task.id,
          kind: "error",
          summary: `Handoff request failed: ${getRedactor().error(error)}`,
          payload: {
            traceId: task.traceId,
            targetDefinition: input.handoff.targetDefinition ?? null,
          },
        });
      }
    }
    if (this.onTaskSettled && status !== "waiting") {
      try {
        await this.onTaskSettled({
          taskId: task.id,
          outcome: status === "completed" ? "completed" : "failed",
          definitionId: task.definition.id,
        });
      } catch (error) {
        this.events.emit({
          scope: task.id,
          kind: "error",
          summary: `Workspace finalization failed: ${getRedactor().error(error)}`,
          payload: { traceId: task.traceId },
        });
      }
    }
    if (this.onWorkerCompletion && status !== "waiting" && !input.handoff) {
      try {
        await this.onWorkerCompletion({
          taskId: task.id,
          outcome: status === "completed" ? "completed" : "failed",
          definitionId: task.definition.id,
        });
      } catch (error) {
        this.events.emit({
          scope: task.id,
          kind: "error",
          summary: `Worker completion notification failed: ${getRedactor().error(error)}`,
          payload: { traceId: task.traceId, definitionId: task.definition.id },
        });
      }
    }
    return result;
  }
}
