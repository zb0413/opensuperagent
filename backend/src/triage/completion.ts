import type { Store } from "../storage/index.js";
import type { EventBus } from "../events/bus.js";
import type { HandoffService } from "../handoff/index.js";
import type {
  HandoffRequest,
  TeamSpec,
  TriageCompletionNotice,
} from "../types.js";
import { getRedactor } from "../logging/index.js";
import { analyzeTraceCompletion } from "./development-tasks.js";

export interface TriageCompletionInput {
  taskId: string;
  outcome: "completed" | "failed";
  definitionId: string;
}

/**
 * Notifies the team triage whenever a non-triage worker task reaches a terminal
 * outcome. The triage then decides whether the whole trace is finished and
 * either dispatches the next worker or concludes the overall task.
 */
export class TriageCompletionService {
  constructor(
    private readonly store: Store,
    private readonly handoff: HandoffService,
    private readonly teams: readonly TeamSpec[],
    private readonly events?: EventBus,
  ) {}

  async notifyWorkerCompletion(input: TriageCompletionInput): Promise<void> {
    try {
      const task = await this.store.tasks.get(input.taskId);
      if (!task) return;

      const triageIds = new Set(this.teams.map((team) => team.triage));
      // Triage tasks do not notify themselves: that would loop forever.
      if (triageIds.has(task.definition.id)) return;

      const team = this.teams.find(
        (candidate) =>
          candidate.triage !== task.definition.id &&
          candidate.workers.includes(task.definition.id),
      );
      if (!team || !team.triage) return;

      const trace = await this.store.tasks.listByTraceId(task.traceId);
      const workerTasks = trace.filter(
        (member) => !triageIds.has(member.definition.id),
      );
      const remaining = workerTasks.filter(
        (member) => !this.store.tasks.isTerminal(member.status),
      );
      const open = workerTasks.filter(
        (member) => member.status === "active" || member.status === "waiting",
      );
      const failed = workerTasks.filter((member) => member.status === "failed");
      const checklist = await analyzeTraceCompletion(
        this.store,
        task.traceId,
        triageIds,
      );
      const allWorkersDone =
        remaining.length === 0 &&
        (!checklist.hasChecklist || checklist.pendingIds.length === 0);

      const responseLengthTruncated = await this.detectResponseLengthTruncation(
        task.id,
        task.result?.summary ?? "",
      );
      const notice: TriageCompletionNotice = {
        traceId: task.traceId,
        workerTaskId: task.id,
        workerId: task.definition.id,
        outcome: input.outcome,
        summary: task.result?.summary ?? "",
        allWorkersDone,
        failedTaskIds: failed.map((member) => member.id),
        remainingTaskIds: remaining.map((member) => member.id),
        openTaskIds: open.map((member) => member.id),
        checklistTotal: checklist.total,
        checklistPendingIds: checklist.pendingIds,
        ...(responseLengthTruncated ? { responseLengthTruncated: true } : {}),
      };

      const triageId = team.triage;
      const request: HandoffRequest = {
        sourceTaskId: task.id,
        targetDefinition: triageId,
        objective: this.buildObjective(notice),
        autoDispatch: true,
        relationKind: "worker_completion",
        completionNotice: notice,
        reason: `Worker ${task.definition.id} ${input.outcome}; notify triage ${triageId}`,
        sourceOutcome: input.outcome,
        initiatedBy: "worker",
      };
      try {
        await this.handoff.requestHandoff(request);
      } catch (error) {
        // A completion notice is the only bridge from a finished worker to the
        // triage. Retry without an artifact so a bad/missing document cannot
        // silently stop the trace.
        try {
          await this.handoff.requestHandoff({
            ...request,
            artifactTypes: [],
            artifactIndex: -1,
          });
          this.events?.emit({
            scope: input.taskId,
            kind: "warning",
            summary: `Triage completion notice retried without artifacts: ${getRedactor().error(error)}`,
            payload: {
              taskId: input.taskId,
              definitionId: input.definitionId,
              outcome: input.outcome,
              traceId: task.traceId,
              targetDefinition: triageId,
            },
          });
        } catch (retryError) {
          this.events?.emit({
            scope: input.taskId,
            kind: "error",
            summary: `Triage completion notice failed: ${getRedactor().error(retryError)}`,
            payload: {
              taskId: input.taskId,
              definitionId: input.definitionId,
              outcome: input.outcome,
              traceId: task.traceId,
              targetDefinition: triageId,
              initialError: getRedactor().error(error),
            },
          });
        }
      }
    } catch (error) {
      this.events?.emit({
        scope: input.taskId,
        kind: "error",
        summary: `Triage completion notice failed: ${getRedactor().error(error)}`,
        payload: {
          taskId: input.taskId,
          definitionId: input.definitionId,
          outcome: input.outcome,
        },
      });
    }
  }

  private async detectResponseLengthTruncation(
    taskId: string,
    summary: string,
  ): Promise<boolean> {
    if (/长度截断|response[_ ]length|两次自动提醒后仍未提交/i.test(summary))
      return true;
    const session = await this.store.sessions.getByOwner(taskId);
    const latestRun = session ? await this.store.runs.latest(session.id) : null;
    const events = (await this.events?.list(taskId, 200)) ?? [];
    return events.some((event) => {
      if (event.kind !== "warning") return false;
      const payload = event.payload as {
        runId?: string;
        reason?: string;
        stopReason?: string;
      } | null;
      const length =
        payload?.reason === "response_length" ||
        payload?.stopReason === "length";
      if (!length) return false;
      return latestRun ? payload?.runId === latestRun.id : true;
    });
  }

  private buildObjective(notice: TriageCompletionNotice): string {
    return [
      `[worker_completion] Worker "${notice.workerId}" finished task ${notice.workerTaskId} with outcome=${notice.outcome} (trace ${notice.traceId}).`,
      `allWorkersDone=${notice.allWorkersDone}; failedTaskIds=${JSON.stringify(notice.failedTaskIds)}; remainingTaskIds=${JSON.stringify(notice.remainingTaskIds)}; openTaskIds=${JSON.stringify(notice.openTaskIds)}; checklistTotal=${notice.checklistTotal}; checklistPendingIds=${JSON.stringify(notice.checklistPendingIds)}.`,
      ...(notice.responseLengthTruncated
        ? [
            "responseLengthTruncated=true; the worker reached the model response length limit (or did not submit after two automatic follow-ups) before submitting a result. Do not retry the same oversized objective unchanged: split it into smaller self-contained subtasks by file boundary and dependency order, dispatch them one at a time, require each subtask to probe the shell environment and working path first, and call _submit_result promptly.",
          ]
        : []),
      "This is a completion notification for the same trace; do not re-classify it as a new user request.",
      "Checklist completion and the final human-confirmation state are enforced by the system; report the facts in your summary.",
    ].join("\n");
  }
}
