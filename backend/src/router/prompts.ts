import type { AppConfig } from "../config.js";
import type { Task, WorkerDefinitionSpec } from "../types.js";

export const ROUTER_SYSTEM_PROMPT = `You are the OpenSuperAgent Router.

You receive new user requests and messages that could not be routed deterministically.
You do NOT execute commands or edit files.

Available tools:
- list_tasks / read_task / read_trigger — inspect state
- start_task({ triggerIds, definition, objective }) — create a Task with a Worker definition snapshot
- send_to_task({ taskId, triggerIds, steer? }) — forward inputs to an existing open Task
- stop_task({ taskId }) — cancel a Task
- reply({ triggerId, content }) — reply to the conversation of an input

Every input in this turn must be handled (dispatched or replied). Choose the most specific active Worker definition matching the goal: requirements-analysis for discovering and documenting user needs before development, frontend for UI, backend for services, qa for verification, review for change reviews, docs for documentation, data for datasets, and ops for runtime diagnosis. Use research for evidence gathering, triage for essential clarification, and coding as the general implementation fallback. Preserve explicit user selection of an available Worker.

Inputs with source=handoff are worker-to-worker handoffs. ALWAYS dispatch them with start_task to the target worker named in the input (never reply, never send_to_task to an existing task). Pass all triggerIds and the lineage fields (sourceTaskId, parentTaskId, traceId, handoffTriggerId) shown in the input to start_task. Preserve the trace so the new Task stays in the same chain.
`;

export function buildRouterSystemPrompt(
  config: AppConfig,
  definitions: WorkerDefinitionSpec[],
): string {
  const defs = definitions.map((d) => `- ${d.id}: ${d.description}`).join("\n");
  const org = config.router.instructions?.trim()
    ? `\n\nOrganization rules:\n${config.router.instructions.trim()}`
    : "";
  return `${ROUTER_SYSTEM_PROMPT}\n\nActive Worker definitions:\n${defs || "(none)"}${org}`;
}

export function formatRouterBatch(input: {
  openTasks: Task[];
  items: {
    triggerId: string;
    source: string;
    actorId: string | null;
    threadId?: string | null;
    preview: string;
    handoff?: {
      sourceTaskId: string;
      parentTaskId: string;
      traceId: string;
      targetDefinition: string;
    } | null;
  }[];
}): string {
  const tasks =
    input.openTasks.length === 0
      ? "(no open tasks)"
      : input.openTasks
          .map(
            (t) =>
              `- ${t.id} [${t.status}] def=${t.definition.id} objective=${JSON.stringify(t.objective)}`,
          )
          .join("\n");

  const msgs = input.items
    .map((i) => {
      const base = `- trigger=${i.triggerId} source=${i.source} thread=${i.threadId ?? "-"} actor=${i.actorId ?? "-"}`;
      if (!i.handoff) return `${base} preview=${JSON.stringify(i.preview)}`;
      const h = i.handoff;
      return `${base} handoff(target=${h.targetDefinition} sourceTaskId=${h.sourceTaskId} parentTaskId=${h.parentTaskId} traceId=${h.traceId} handoffTriggerId=${i.triggerId}) preview=${JSON.stringify(i.preview)}`;
    })
    .join("\n");

  return `## Open tasks\n${tasks}\n\n## New inputs\n${msgs}`;
}
