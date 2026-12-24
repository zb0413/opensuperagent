import { parseArgs } from "node:util";
import type { CliCommandDefinition } from "@tomsun28/pizza/sdk";
import type { WorkerControls } from "./controls.js";
import type { HandoffDirective, SubmitOutcome, TaskQuestion } from "../types.js";
import { validateToolArguments } from "../llm/tool-validation.js";

export const QUESTION_HINT =
  "For needs_input always include questions: each needs type and prompt (id is optional); prefer single or multi with 2-12 concrete options when choices can be inferred, otherwise use text; keep notice as a short summary.";

export const RESULT_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    outcome: { type: "string", enum: ["completed", "failed", "needs_input"] },
    notice: { type: "string" },
    summary: { type: "string" },
    artifacts: { type: "array", items: { type: "string" } },
    artifactTypes: { type: "array", items: { type: "string" } },
    questions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          type: { type: "string", enum: ["single", "multi", "text"] },
          prompt: { type: "string" },
          options: { type: "array", items: { type: "string" } },
          required: { type: "boolean" },
          placeholder: { type: "string" },
        },
        required: ["type", "prompt"],
        additionalProperties: false,
      },
    },
    handoff: {
      type: "object",
      properties: {
        targetDefinition: { type: "string" },
        objective: { type: "string" },
        artifactTypes: { type: "array", items: { type: "string" } },
        artifactIndex: { type: "integer" },
        artifactPath: { type: "string" },
        copyArtifactsFrom: { type: "string" },
        taskItemIds: { type: "array", items: { type: "string" } },
        changedFiles: { type: "array", items: { type: "string" } },
        autoDispatch: { type: "boolean" },
        relationKind: {
          type: "string",
          enum: ["handoff", "reassign", "continue", "worker_completion"],
        },
        continueFromTaskId: { type: "string" },
        reason: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  required: ["outcome", "notice", "summary"],
  additionalProperties: false,
};

export function validateResult(value: unknown): Record<string, unknown> {
  const invalid = validateToolArguments(value, RESULT_SCHEMA);
  if (invalid) throw new Error(`Invalid _submit_result arguments: ${invalid}`);
  return value as Record<string, unknown>;
}

function parseResult(args: string[], heredoc?: string): Record<string, unknown> {
  if (heredoc !== undefined) {
    if (args.length !== 1 || args[0] !== "--json")
      throw new Error("_submit_result: use --json with a JSON heredoc; do not mix it with other flags");
    return validateResult(JSON.parse(heredoc));
  }
  const { values } = parseArgs({
    args,
    strict: true,
    allowPositionals: false,
    options: {
      json: { type: "string" },
      outcome: { type: "string" },
      notice: { type: "string" },
      summary: { type: "string" },
      artifact: { type: "string", multiple: true },
    },
  });
  if (values.json !== undefined) {
    if (Object.keys(values).length !== 1)
      throw new Error("_submit_result: --json cannot be combined with other flags");
    return validateResult(JSON.parse(values.json));
  }
  const { artifact, ...result } = values;
  return validateResult({ ...result, ...(artifact ? { artifacts: artifact } : {}) });
}

/** A fixed task command dispatched by Pizza's native CLI before shell fallback. */
export function submitResultCommand(input: {
  controls: WorkerControls;
  taskId: string;
  sessionId: string;
  runId: () => string;
}): CliCommandDefinition<Record<string, unknown>> {
  return {
    name: "_submit_result",
    description: `Submit this Task's result and notify its user. ${QUESTION_HINT}`,
    help: [
      "_submit_result --outcome completed|failed|needs_input --notice TEXT --summary TEXT [--artifact PATH ...]",
      "Or: _submit_result --json '<JSON object>'",
      "Or: _submit_result --json <<'RESULT'\n{\"outcome\":\"completed\",\"notice\":\"Done\",\"summary\":\"Verified\",\"artifacts\":[],\"artifactTypes\":[]}\nRESULT",
      `Structured questions: ${QUESTION_HINT} The Waiting for input page renders choices or free text.`,
      "Optional handoff: add \"handoff\":{\"targetDefinition\":\"plan\",\"objective\":\"...\",\"artifactTypes\":[\"requirements-document\"]} to route the next stage through the Router.",
      "Reference-style handoff: keep objective short (task item id + constraints) and add \"taskItemIds\":[\"T-01\"] (the checklist item ids this dispatch covers), optional \"changedFiles\" and \"artifactPath\":\"docs/development-tasks.md\" (workspace-relative); the referenced file is copied into the downstream workspace as docs/handoff-requirements.md. Do not inline long documents or the checklist body into objective: structured taskItemIds are the completion evidence, while checkbox marks are documentation only. Optional \"copyArtifactsFrom\":\"<taskId>\" copies the whole source workspace instead.",
      "Deferred handoff: with --outcome needs_input the handoff is stored on the Task and routed only after the user confirms from the Waiting for input list (no autoDispatch).",
      "Automatic reassignment: add \"autoDispatch\":true,\"relationKind\":\"reassign\",\"reason\":\"...\" inside handoff; Router creates the child Task immediately and keeps sourceTaskId/parentTaskId/traceId lineage.",
      "Continuation relay: add \"autoDispatch\":true,\"relationKind\":\"continue\",\"continueFromTaskId\":\"<original task id>\" inside handoff; the Router reuses the original worker and copies its artifacts into the child Task.",
      "Worker completion notification: the system automatically notifies the team triage with relationKind=\"worker_completion\" after a non-triage task reaches a terminal outcome; workers normally do not write it by hand.",
      "Completed requires no running server operation and no pending input. Task, session and Run IDs are supplied by the system.",
    ].join("\n"),
    parseArguments: parseResult,
    async execute(toolCallId, params, signal) {
      signal?.throwIfAborted();
      const args = validateResult(params);
      const result = await input.controls.submitResult({
        taskId: input.taskId,
        sessionId: input.sessionId,
        runId: input.runId(),
        toolCallId,
        outcome: args.outcome as SubmitOutcome,
        notice: args.notice as string,
        summary: args.summary as string,
        artifacts: args.artifacts as string[] | undefined,
        artifactTypes: args.artifactTypes as string[] | undefined,
        questions: args.questions as TaskQuestion[] | undefined,
        handoff: args.handoff as HandoffDirective | undefined,
      });
      return {
        details: { result },
        content: [{ type: "text", text: JSON.stringify(result) }],
      };
    },
  };
}
