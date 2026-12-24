import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DataPaths } from "../paths.js";
import type { EventBus } from "../events/bus.js";
import type { Ingress } from "../ingress/index.js";
import type { Store } from "../storage/index.js";
import type {
  HandoffRequest,
  HandoffResult,
  TaskResult,
  WorkerDefinitionSpec,
} from "../types.js";
import type { WorkerPredicate } from "../worker/allowlist.js";
import { HttpError } from "../channels/http.js";
import { resolveArtifactPath } from "../api/workspace-view.js";
import { getRedactor } from "../logging/index.js";
import { reserveTaskForTrigger } from "../tasks/create.js";

const MAX_HANDOFF_INLINE_BYTES = 32 * 1024;
/** Objective cap when the source document is attached; beyond it the text is truncated. */
const MAX_DIRECTIVE_OBJECTIVE_CHARS = 4000;

function formatConfirmedAnswers(result?: TaskResult | null): string[] {
  if (!result?.answers?.length) return [];
  const byId = new Map((result.questions ?? []).map((question) => [question.id, question]));
  const lines = result.answers.map((answer) => {
    const question = byId.get(answer.id);
    const value = Array.isArray(answer.value)
      ? answer.value.join("、")
      : String(answer.value);
    return `- ${question?.prompt ?? answer.id}：${value}`;
  });
  return ["", "# 用户确认的答案", ...lines];
}

export interface HandoffServiceDeps {
  store: Store;
  paths: DataPaths;
  events: EventBus;
  ingress: Ingress;
  isWorkerEnabled: WorkerPredicate;
  enabledDefinitions: () => Promise<WorkerDefinitionSpec[]>;
  /** Called when a waiting task is approved and settled by the handoff. */
  onConfirmed?: (taskId: string) => Promise<void> | void;
}

/** Turns a handoff request into a router-bound trigger so dispatch always goes through Router. */
export class HandoffService {
  constructor(private readonly deps: HandoffServiceDeps) {}

  async requestHandoff(input: HandoffRequest): Promise<HandoffResult> {
    const { store, events, ingress } = this.deps;
    const source = await store.tasks.get(input.sourceTaskId);
    if (!source) throw new HttpError(404, "Source task not found");

    // A worker may submit `needs_input` together with a handoff directive. The
    // task then rests in `waiting` with the directive persisted in its result
    // until the user approves it; no downstream task is created in the meantime.
    const deferred = source.status === "waiting" ? source.result?.handoff : undefined;
    const effective = {
      targetDefinition: input.targetDefinition ?? deferred?.targetDefinition,
      objective: input.objective ?? deferred?.objective,
      artifactTypes: input.artifactTypes ?? deferred?.artifactTypes,
      artifactIndex: input.artifactIndex ?? deferred?.artifactIndex,
      artifactPath: input.artifactPath ?? deferred?.artifactPath,
      copyArtifactsFrom: input.copyArtifactsFrom ?? deferred?.copyArtifactsFrom,
      taskItemIds: input.taskItemIds ?? deferred?.taskItemIds,
      changedFiles: input.changedFiles ?? deferred?.changedFiles,
      autoDispatch: input.autoDispatch ?? deferred?.autoDispatch,
      relationKind: input.relationKind ?? deferred?.relationKind,
      continueFromTaskId:
        input.continueFromTaskId ?? deferred?.continueFromTaskId,
      completionNotice: input.completionNotice ?? deferred?.completionNotice,
      reason: input.reason ?? deferred?.reason,
      sourceOutcome: input.sourceOutcome ?? source.result?.outcome,
    };
    const relationKind =
      effective.relationKind ??
      (effective.autoDispatch === true && source.status === "failed"
        ? "reassign"
        : "handoff");
    const canReassign = relationKind === "reassign" && source.status === "failed";
    const canConfirm = source.status === "waiting" && !!deferred;
    const canContinue = relationKind === "continue";
    const canNotify =
      relationKind === "worker_completion" &&
      (source.status === "completed" || source.status === "failed");
    if (
      source.status !== "completed" &&
      !canReassign &&
      !canConfirm &&
      !canContinue &&
      !canNotify
    )
      throw new HttpError(409, "Source task must be completed before handoff");

    // A continue handoff is a relay: the original Task, never the triage Task,
    // decides the target worker and the lineage of the downstream Task.
    let original = source;
    if (canContinue) {
      const originalId = effective.continueFromTaskId || source.parentTaskId;
      if (originalId && originalId !== source.id) {
        const loaded = await store.tasks.get(originalId);
        if (!loaded) throw new HttpError(404, "Continuation source task not found");
        original = loaded;
      }
    }
    const targetId = canContinue
      ? original.definition.id
      : effective.targetDefinition?.trim() || "plan";
    const enabledDefinitions = await this.deps.enabledDefinitions();
    const availableWorkers = enabledDefinitions
      .filter((candidate) => this.deps.isWorkerEnabled(candidate.id))
      .map((candidate) => candidate.id);
    const workerList = availableWorkers.join(", ") || "(none)";
    if (!this.deps.isWorkerEnabled(targetId))
      throw new HttpError(
        409,
        `Worker "${targetId}" is not enabled by team workers; available workers: ${workerList}`,
      );
    const definition = enabledDefinitions.find((d) => d.id === targetId);
    if (!definition)
      throw new HttpError(
        409,
        `Worker "${targetId}" is not available; available workers: ${workerList}`,
      );

    const traceId = canContinue
      ? original.traceId
      : input.traceId || source.traceId || source.id;
    const sourceTaskId = canContinue
      ? original.sourceTaskId || original.id
      : source.sourceTaskId || source.id;
    const parentTaskId = canContinue ? original.id : source.id;
    // A completion notice is a distinct event from the worker's own handoff.
    // Give it a separate idempotency namespace so an earlier handoff to the
    // same target cannot swallow the triage notification.
    const isCompletionNotice = relationKind === "worker_completion";
    const idempotencyKey = isCompletionNotice
      ? `handoff:${source.id}:${targetId}:worker_completion`
      : `handoff:${source.id}:${targetId}`;

    const prior = await store.toolActions.get(source.id, idempotencyKey);
    if (prior) return { ...(prior.result as HandoffResult), created: false };
    if (!isCompletionNotice) {
      const legacy = await store.toolActions.get(source.id, `handoff:${source.id}`);
      if (legacy) {
        const previous = legacy.result as { triggerId?: string };
        return {
          triggerId: previous.triggerId ?? `handoff:${source.id}`,
          traceId: source.traceId,
          status: "routed",
          sourceTaskId: source.id,
          targetDefinition: targetId,
          created: false,
        };
      }
    }

    const artifacts = source.result?.artifacts ?? [];
    const artifactTypes = effective.artifactTypes ?? source.result?.artifactTypes ?? [];
    let artifactIndex = effective.artifactIndex ?? artifactTypes.indexOf("requirements-document");
    if (isCompletionNotice) {
      // A completion notice carries the worker snapshot in its objective, so an
      // artifact is optional. Prefer the development task list, then the
      // requirements document. An explicit -1 opts out of artifacts entirely.
      if (effective.artifactIndex === undefined) {
        artifactIndex = artifacts.findIndex((path) =>
          /development-tasks\.md$/i.test(path),
        );
        if (artifactIndex < 0)
          artifactIndex = artifacts.findIndex(
            (path) => /requirements/i.test(path) && /\.md$/i.test(path),
          );
      }
    } else {
      if (artifactIndex < 0)
        artifactIndex = artifacts.findIndex(
          (path) => /requirements/i.test(path) && /\.md$/i.test(path),
        );
      if (artifactIndex < 0 && artifacts.length > 0) artifactIndex = 0;
    }
    // A completion notice must never be dropped because a document type is
    // absent: its objective already carries the completion snapshot.
    const requiresDocument =
      !isCompletionNotice && artifactTypes.includes("requirements-document");
    if (
      !canContinue &&
      (artifactIndex < 0 || !artifacts[artifactIndex]) &&
      requiresDocument
    )
      throw new HttpError(400, "Requirements document artifact is missing");

    // Continuation copies the whole work product set in createTaskForTrigger;
    // inlining a single document here would lose everything else.
    let documentPath = canContinue
      ? undefined
      : artifactIndex >= 0
        ? artifacts[artifactIndex]
        : undefined;
    // A directive-supplied artifactPath is an explicit reference: it wins over
    // the artifact-index guess so the objective can stay a short pointer.
    const directiveArtifactPath = effective.artifactPath?.trim();
    if (!canContinue && directiveArtifactPath) {
      const resolved = resolveArtifactPath(source, directiveArtifactPath);
      if (resolved && existsSync(resolved)) documentPath = directiveArtifactPath;
    }
    let inlineDocumentContent: string | null = null;
    let artifactPath: string | null = null;
    let artifactSize = 0;
    if (documentPath) {
      const sourceAbsolute = resolveArtifactPath(source, documentPath);
      if (!sourceAbsolute || !existsSync(sourceAbsolute)) {
        if (relationKind !== "worker_completion")
          throw new HttpError(400, "Handoff artifact file is missing in task workspace");
        documentPath = undefined;
      } else {
        const bytes = readFileSync(sourceAbsolute);
        artifactSize = bytes.length;
        if (bytes.length <= MAX_HANDOFF_INLINE_BYTES) {
          inlineDocumentContent = bytes.toString("utf8");
        } else {
          mkdirSync(this.deps.paths.blobs, { recursive: true });
          artifactPath = join(this.deps.paths.blobs, `handoff-${traceId}.md`);
          writeFileSync(artifactPath, bytes);
        }
      }
    }

    const baseObjective =
      effective.objective?.trim() ||
      `Approved handoff from ${source.definition.id} task ${source.id}`;
    // When the source document is attached, a bloated objective is redundant:
    // truncate it so the downstream prompt stays compact and points at the
    // materialized docs/handoff-requirements.md instead.
    const objectiveAttachmentNote =
      documentPath && !inlineDocumentContent
        ? "The full document is copied to docs/handoff-requirements.md in this task's workspace."
        : null;
    const trimmedObjective =
      documentPath && baseObjective.length > MAX_DIRECTIVE_OBJECTIVE_CHARS
        ? `${baseObjective.slice(0, MAX_DIRECTIVE_OBJECTIVE_CHARS)}…\n[objective truncated; the full source document is attached as docs/handoff-requirements.md]`
        : baseObjective;
    const reason = effective.reason?.trim() || source.result?.summary;
    const objective = [
      trimmedObjective,
      relationKind === "reassign"
        ? `Reassign reason: ${reason || "not specified"}.`
        : null,
      canContinue
        ? `Continuation of task ${original.id}. All files from the previous task are copied into this workspace; continue from them and do not redo completed work.`
        : relationKind === "worker_completion"
          ? "Worker completion notification: continue dispatching pending checklist items if any; the system enforces checklist completion and the final human-confirmation state."
          : "Continue this work as the next stage of the same trace.",
      `Source task: ${canContinue ? original.id : source.id}; trace: ${traceId}; target worker: ${targetId}.`,
      "",
      `# Handoff payload (source task: ${canContinue ? original.id : source.id})`,
      "",
      canContinue
        ? "(the previous task's artifacts are copied into this workspace)"
        : documentPath
          ? inlineDocumentContent ?? objectiveAttachmentNote
          : "(no artifact attached)",
      ...formatConfirmedAnswers(source.result),
    ]
      .filter((line): line is string => line !== null)
      .join("\n");

    const origin = await store.triggers.get(source.originTriggerId);
    const autoDispatch = canContinue || effective.autoDispatch === true;
    const label =
      relationKind === "continue"
        ? "Continue"
        : relationKind === "reassign"
          ? "Reassign"
          : relationKind === "worker_completion"
            ? "Completion"
            : "Handoff";
    const result = await ingress.accept({
      source: "handoff",
      externalId: isCompletionNotice
        ? `handoff:${source.id}:${targetId}:worker_completion:${traceId}`
        : `handoff:${source.id}:${targetId}:${traceId}`,
      threadId: origin?.threadId ?? undefined,
      actorId: source.ownerId,
      forceRouter: true,
      preview: `${label} ${source.definition.id} → ${targetId} (trace ${traceId})`,
      payload: {
        text: objective,
        handoff: {
          sourceTaskId,
          parentTaskId,
          traceId,
          targetDefinition: targetId,
          artifactPath,
          artifactType: documentPath ? artifactTypes[artifactIndex] ?? "artifact" : null,
          autoDispatch,
          relationKind,
          continueFromTaskId: canContinue ? original.id : null,
          copyArtifactsFrom: canContinue
            ? original.id
            : (effective.copyArtifactsFrom ?? null),
          taskItemIds: effective.taskItemIds ?? null,
          changedFiles: effective.changedFiles ?? artifacts ?? null,
          completionNotice: effective.completionNotice ?? null,
          reason: reason ?? null,
          sourceOutcome: effective.sourceOutcome ?? null,
        },
      },
    });
    if (result.decision?.kind === "ignore")
      throw new HttpError(409, "Handoff trigger was not routed to the router");

    // Reserve the downstream Task synchronously so the API can return its id.
    // The Router adopts this same Task by originTriggerId when it dispatches
    // the handoff trigger, so the id stays stable through classification.
    let taskId: string | undefined;
    if (!result.duplicate) {
      const reserved = await reserveTaskForTrigger({
        store,
        triggerId: result.trigger.id,
        text: objective,
        ownerId: source.ownerId,
      });
      taskId = reserved.id;
      events.emit({
        scope: reserved.id,
        kind: "task.reserved",
        summary: `Task ${reserved.id} reserved for an incoming handoff`,
        payload: {
          taskId: reserved.id,
          triggerId: result.trigger.id,
        },
      });
    }

    const handoffResult: HandoffResult = {
      triggerId: result.trigger.id,
      traceId,
      status: "routed",
      sourceTaskId: source.id,
      targetDefinition: targetId,
      relationKind,
      created: !result.duplicate,
      taskId,
    };
    await store.toolActions.recordOrGet({
      sessionId: source.id,
      toolCallId: idempotencyKey,
      runId: `handoff:${source.id}`,
      tool: "handoff",
      result: handoffResult,
    });

    events.emit({
      scope: source.id,
      kind: "handoff",
      summary: `${label} to ${targetId} routed through router (trace ${traceId})`,
      payload: {
        sourceTaskId: source.id,
        targetTaskId: null,
        triggerId: result.trigger.id,
        traceId,
        parentTaskId,
        continueFromTaskId: canContinue ? original.id : null,
        definitionId: targetId,
        artifactPath: documentPath ?? null,
        artifactSize,
        initiatedBy: input.initiatedBy,
        relationKind,
        autoDispatch,
      },
    });
    events.emit({
      scope: "router",
      kind: "handoff.routed",
      summary: `${label} trigger ${result.trigger.id} queued for ${targetId}`,
      payload: {
        triggerId: result.trigger.id,
        sourceTaskId: source.id,
        parentTaskId,
        traceId,
        targetDefinition: targetId,
        relationKind,
        autoDispatch,
      },
    });

    if (canConfirm) {
      const settled = await store.tasks.transition(source.id, "waiting", "completed");
      if (settled && this.deps.onConfirmed) {
        try {
          await this.deps.onConfirmed(source.id);
        } catch (error) {
          events.emit({
            scope: source.id,
            kind: "error",
            summary: `Workspace finalization failed after handoff approval: ${getRedactor().error(error)}`,
            payload: { traceId },
          });
        }
      }
    }

    return handoffResult;
  }
}
