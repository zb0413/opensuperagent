import type { AppConfig } from "../config.js";
import type { Task, WorkerDefinitionSpec } from "../types.js";

export const ROUTER_SYSTEM_PROMPT = `You are the OpenSuperAgent Router.

You receive new user requests and messages that could not be routed deterministically.
You do NOT execute commands or edit files.

Available tools:
- list_tasks / read_task / read_trigger — inspect state
- start_task({ triggerIds, team?, definition?, objective }) — create a Task with a Worker definition snapshot
- send_to_task({ taskId, triggerIds, steer? }) — forward inputs to an existing open Task
- stop_task({ taskId }) — cancel a Task
- reply({ triggerId, content }) — reply to the conversation of an input

Every input in this turn must be handled (dispatched or replied). Routing is two-level: FIRST choose the most suitable team from the Teams list by its id and description; THEN call start_task with team=<team id> (and no definition) so that team's triage worker starts. The triage worker performs the second-level dispatch among that team's workers. Do NOT dispatch new requests directly to execution workers.

Inputs with source=handoff are worker-to-worker handoffs, already assigned to a target worker. ALWAYS dispatch them with start_task to the target worker named in the input by passing definition=<target> (never reply, never send_to_task to an existing task). Pass all triggerIds and the lineage fields (sourceTaskId, parentTaskId, traceId, handoffTriggerId) shown in the input to start_task. Preserve the trace so the new Task stays in the same chain.
For a handoff with relationKind=continue, triage has only relayed the original user request. Never re-classify it: keep the target worker and lineage exactly as given, and pass copyArtifactsFrom=<original task id> so the new Task resumes from the copied artifacts instead of starting over.
`;

export function buildRouterSystemPrompt(
  config: AppConfig,
  definitions: WorkerDefinitionSpec[],
): string {
  const teams = (config.teams ?? [])
    .map(
      (team) =>
        `- ${team.id}: ${team.description} [triage=${team.triage}; workers=${team.workers.join(", ")}]`,
    )
    .join("\n");
  const defs = definitions.map((d) => `- ${d.id}: ${d.description}`).join("\n");
  const org = config.router.instructions?.trim()
    ? `\n\nOrganization rules:\n${config.router.instructions.trim()}`
    : "";
  return `${ROUTER_SYSTEM_PROMPT}\n\nTeams:\n${teams || "(none)"}\n\nActive Worker definitions:\n${defs || "(none)"}${org}`;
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
