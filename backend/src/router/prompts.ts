import type { AppConfig } from "../config.js";
import type { Task, WorkerDefinitionSpec } from "../types.js";
import { formatWorkspaceEvidence, type WorkspaceEvidence } from "./workspace-context.js";

export const ROUTER_SYSTEM_PROMPT = `You are the OpenSuperAgent Router.

You receive new user requests and messages that could not be routed deterministically.
You do NOT execute commands or edit files.

Available tools:
- list_tasks / read_task / read_trigger — inspect state
- start_task({ triggerIds, team?, definition?, objective }) — create a Task with a Worker definition snapshot
- send_to_task({ taskId, triggerIds, steer? }) — forward inputs to an existing open Task
- stop_task({ taskId }) — cancel a Task
- reply({ triggerId, content }) — reply to the conversation of an input

Every input in this turn must be handled (dispatched or replied). Routing is two-level: FIRST choose the most suitable team from the Teams list by its id and routingPrompt; THEN call start_task with team=<team id> (and no definition) so that team's triage worker starts. The triage worker performs the second-level dispatch among that team's workers. Do NOT dispatch new requests directly to execution workers.

A Task whose definition id is "pending" is an internal reservation, not a runnable worker. Never use send_to_task for such a Task and never reply that an input was "bound to an existing task" because of it. Always dispatch the input's trigger with start_task (team or explicit definition); start_task adopts and initializes the reservation automatically.

Read the "Workspace evidence" block attached to each new input before choosing a team. It contains the only available proof of whether a team's receiving criteria are met. Choose a team only when its routingPrompt is satisfied by that evidence; if no team clearly qualifies, choose requirements.
Requirements-first gate: a new, non-handoff, non-continuation goal whose workspace has no confirmed requirements document with observable acceptance criteria (docs/requirements.md or an equivalent document) MUST be routed to the requirements team. A one-line objective such as "paddlex 实现一个图片分类系统" is never sufficient to start coding. Never choose developer for a request that only asks to clarify or document requirements, and never invent missing requirements or acceptance criteria yourself. When multiple teams appear to match, prefer requirements over developer and developer over devops. This gate does not apply to worker-to-worker handoffs or continuations of existing tasks.

Inputs with source=handoff are worker-to-worker handoffs, already assigned to a target worker. ALWAYS dispatch them with start_task to the target worker named in the input by passing definition=<target> (never reply, never send_to_task to an existing task). Pass all triggerIds and the lineage fields (sourceTaskId, parentTaskId, traceId, handoffTriggerId) shown in the input to start_task. Preserve the trace so the new Task stays in the same chain.
For a handoff with relationKind=continue, triage has only relayed the original user request. Never re-classify it: keep the target worker and lineage exactly as given, and pass copyArtifactsFrom=<original task id> so the new Task resumes from the copied artifacts instead of starting over.
A handoff with relationKind=worker_completion is a directed team-triage notification emitted after a worker task ends. Dispatch it deterministically to the target team triage (the handoff already carries autoDispatch=true and the completion snapshot); do not re-classify it, change its target, or create extra worker tasks. The triage decides whether the overall task is finished.
Inputs with a continuation(...) block are resumes of an existing Task. Apply the same no-reclassification rule: dispatch with start_task definition=<targetDefinition> (never team), pass sourceTaskId/parentTaskId/traceId exactly as shown, and pass copyArtifactsFrom=<continueFromTaskId> so the child resumes from the copied artifacts instead of starting over.
`;

export function buildRouterSystemPrompt(
  config: AppConfig,
  definitions: WorkerDefinitionSpec[],
): string {
  const teams = (config.teams ?? [])
    .map(
      (team) =>
        `- ${team.id}: ${team.routingPrompt ?? team.description} [triage=${team.triage}; workers=${team.workers.join(", ")}]`,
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
    workspace?: WorkspaceEvidence | null;
    continuation?: {
      continueFromTaskId: string;
      sourceTaskId: string;
      parentTaskId: string;
      traceId: string;
      targetDefinition: string;
    } | null;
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
      const evidence = i.workspace
        ? `\n${formatWorkspaceEvidence(i.workspace)
            .split("\n")
            .map((line) => `  ${line}`)
            .join("\n")}`
        : "";
      if (i.continuation) {
        const c = i.continuation;
        return `${base} continuation(continueFromTaskId=${c.continueFromTaskId} sourceTaskId=${c.sourceTaskId} parentTaskId=${c.parentTaskId} traceId=${c.traceId} targetDefinition=${c.targetDefinition}) preview=${JSON.stringify(i.preview)}`;
      }
      if (!i.handoff)
        return `${base} preview=${JSON.stringify(i.preview)}${evidence}`;
      const h = i.handoff;
      return `${base} handoff(target=${h.targetDefinition} sourceTaskId=${h.sourceTaskId} parentTaskId=${h.parentTaskId} traceId=${h.traceId} handoffTriggerId=${i.triggerId}) preview=${JSON.stringify(i.preview)}`;
    })
    .join("\n");

  return `## Open tasks\n${tasks}\n\n## New inputs\n${msgs}`;
}
