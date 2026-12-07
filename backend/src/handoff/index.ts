import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DataPaths } from "../paths.js";
import type { EventBus } from "../events/bus.js";
import type { Ingress } from "../ingress/index.js";
import type { Store } from "../storage/index.js";
import type {
  HandoffRequest,
  HandoffResult,
  WorkerDefinitionSpec,
} from "../types.js";
import type { WorkerPredicate } from "../worker/allowlist.js";
import { HttpError } from "../channels/http.js";
import { resolveArtifactPath } from "../api/workspace-view.js";

const MAX_HANDOFF_INLINE_BYTES = 32 * 1024;

export interface HandoffServiceDeps {
  store: Store;
  paths: DataPaths;
  events: EventBus;
  ingress: Ingress;
  isWorkerEnabled: WorkerPredicate;
  enabledDefinitions: () => Promise<WorkerDefinitionSpec[]>;
}

/** Turns a handoff request into a router-bound trigger so dispatch always goes through Router. */
export class HandoffService {
  constructor(private readonly deps: HandoffServiceDeps) {}

  async requestHandoff(input: HandoffRequest): Promise<HandoffResult> {
    const { store, events, ingress } = this.deps;
    const source = await store.tasks.get(input.sourceTaskId);
    if (!source) throw new HttpError(404, "Source task not found");
    const relationKind =
      input.relationKind ??
      (input.autoDispatch === true && source.status === "failed"
        ? "reassign"
        : "handoff");
    const canReassign = relationKind === "reassign" && source.status === "failed";
    if (source.status !== "completed" && !canReassign)
      throw new HttpError(409, "Source task must be completed before handoff");

    const targetId = input.targetDefinition?.trim() || "coding";
    if (!this.deps.isWorkerEnabled(targetId))
      throw new HttpError(409, `Worker "${targetId}" is not enabled by config.works`);
    const definition = (await this.deps.enabledDefinitions()).find(
      (d) => d.id === targetId,
    );
    if (!definition)
      throw new HttpError(409, `Worker "${targetId}" is not available`);

    const traceId = input.traceId || source.traceId || source.id;
    const sourceTaskId = source.sourceTaskId || source.id;
    const parentTaskId = source.id;
    const idempotencyKey = `handoff:${source.id}:${targetId}`;

    const prior = await store.toolActions.get(source.id, idempotencyKey);
    if (prior) return { ...(prior.result as HandoffResult), created: false };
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

    const artifacts = source.result?.artifacts ?? [];
    const artifactTypes = input.artifactTypes ?? source.result?.artifactTypes ?? [];
    let artifactIndex = input.artifactIndex ?? artifactTypes.indexOf("requirements-document");
    if (artifactIndex < 0)
      artifactIndex = artifacts.findIndex(
        (path) => /requirements/i.test(path) && /\.md$/i.test(path),
      );
    if (artifactIndex < 0 && artifacts.length > 0) artifactIndex = 0;
    const requiresDocument = source.definition.id === "requirements-analysis";
    if ((artifactIndex < 0 || !artifacts[artifactIndex]) && requiresDocument)
      throw new HttpError(400, "Requirements document artifact is missing");

    const documentPath = artifactIndex >= 0 ? artifacts[artifactIndex] : undefined;
    let inlineDocumentContent: string | null = null;
    let artifactPath: string | null = null;
    let artifactSize = 0;
    if (documentPath) {
      const sourceAbsolute = resolveArtifactPath(source, documentPath);
      if (!sourceAbsolute || !existsSync(sourceAbsolute))
        throw new HttpError(400, "Handoff artifact file is missing in task workspace");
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

    const baseObjective =
      input.objective?.trim() ||
      `Approved handoff from ${source.definition.id} task ${source.id}`;
    const reason = input.reason?.trim() || source.result?.summary;
    const objective = [
      baseObjective,
      relationKind === "reassign"
        ? `Reassign reason: ${reason || "not specified"}.`
        : null,
      "",
      "Continue this work as the next stage of the same trace.",
      `Source task: ${source.id}; trace: ${traceId}; target worker: ${targetId}.`,
      "",
      `# Handoff payload (source task: ${source.id})`,
      "",
      documentPath
        ? inlineDocumentContent ??
          "The full document is copied to docs/handoff-requirements.md in this task's workspace."
        : "(no artifact attached)",
    ]
      .filter((line): line is string => line !== null)
      .join("\n");

    const origin = await store.triggers.get(source.originTriggerId);
    const autoDispatch = input.autoDispatch === true;
    const label = relationKind === "reassign" ? "Reassign" : "Handoff";
    const result = await ingress.accept({
      source: "handoff",
      externalId: `handoff:${source.id}:${targetId}:${traceId}`,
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
          reason: reason ?? null,
          sourceOutcome: input.sourceOutcome ?? source.result?.outcome ?? null,
        },
      },
    });
    if (result.decision?.kind === "ignore")
      throw new HttpError(409, "Handoff trigger was not routed to the router");

    const handoffResult: HandoffResult = {
      triggerId: result.trigger.id,
      traceId,
      status: "routed",
      sourceTaskId: source.id,
      targetDefinition: targetId,
      relationKind,
      created: !result.duplicate,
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

    return handoffResult;
  }
}
