import type { ChatTool } from "./types.js";
import type { RouterTools } from "../router/tools.js";
import type { Store } from "../storage/index.js";

export const ROUTER_CHAT_TOOLS: ChatTool[] = [
  {
    type: "function",
    function: {
      name: "list_tasks",
      description: "List open, runnable tasks (pending/active/waiting). Uninitialized reservations are hidden.",
      parameters: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_task",
      description: "Read one runnable task by id; uninitialized reservations are not readable.",
      parameters: {
        type: "object",
        properties: { taskId: { type: "string" } },
        required: ["taskId"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_trigger",
      description: "Read one inbound trigger by id.",
      parameters: {
        type: "object",
        properties: { triggerId: { type: "string" } },
        required: ["triggerId"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "start_task",
      description:
        "Create or adopt a Task with a worker definition snapshot and assign triggerIds as first inputs. For a new request pass `team` to start that team's triage worker; for a handoff pass the explicit `definition` target. Same trigger can only be assigned once. This also adopts any internal reservation for the trigger, so always use it for new goals.",
      parameters: {
        type: "object",
        properties: {
          triggerIds: {
            type: "array",
            items: { type: "string" },
            minItems: 1,
          },
          team: {
            type: "string",
            description: "Team id from the Teams list; starts that team's triage worker",
          },
          definition: {
            type: "string",
            description: "Explicit worker definition id (handoffs); omit when team is supplied",
          },
          objective: { type: "string" },
          sourceTaskId: {
            type: "string",
            description: "Original task at the root of a handoff chain",
          },
          parentTaskId: {
            type: "string",
            description: "Direct upstream task in a handoff chain",
          },
          traceId: {
            type: "string",
            description: "Shared trace id for the handoff chain",
          },
          handoffTriggerId: {
            type: "string",
            description: "Trigger that carried the handoff into the router",
          },
          copyArtifactsFrom: {
            type: "string",
            description: "Task id whose completed artifacts must be copied into the new workspace",
          },
        },
        required: ["triggerIds", "objective"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "send_to_task",
      description: "Forward triggerIds to an existing runnable open Task. Uninitialized reservations cannot be targets; use start_task for them.",
      parameters: {
        type: "object",
        properties: {
          taskId: { type: "string" },
          triggerIds: { type: "array", items: { type: "string" }, minItems: 1 },
          steer: { type: "boolean" },
        },
        required: ["taskId", "triggerIds"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "stop_task",
      description: "Cancel a task.",
      parameters: {
        type: "object",
        properties: { taskId: { type: "string" } },
        required: ["taskId"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "reply",
      description:
        "Send one reply to a current input trigger without starting a task. Repeated calls for that trigger reuse its delivery.",
      parameters: {
        type: "object",
        properties: {
          triggerId: { type: "string" },
          content: { type: "string" },
        },
        required: ["triggerId", "content"],
        additionalProperties: false,
      },
    },
  },
];

const WATCHDOG_TOOL_NAMES = new Set(["list_tasks", "read_task", "read_trigger"]);

export const WATCHDOG_CHAT_TOOLS: ChatTool[] = ROUTER_CHAT_TOOLS.filter((tool) =>
  WATCHDOG_TOOL_NAMES.has(tool.function.name),
);

export async function executeRouterTool(input: {
  tools: RouterTools;
  store: Store;
  sessionId: string;
  runId: string;
  toolCallId: string;
  name: string;
  args: Record<string, unknown>;
}): Promise<unknown> {
  const { tools, name, args } = input;
  switch (name) {
    case "list_tasks":
      return (await tools.listTasks()).map((t) => ({
        id: t.id,
        status: t.status,
        objective: t.objective,
        definition: t.definition.id,
      }));
    case "read_task":
      return tools.readTask(String(args.taskId));
    case "read_trigger":
      return tools.readTrigger(String(args.triggerId));
    case "start_task":
      return tools.startTask({
        sessionId: input.sessionId,
        toolCallId: input.toolCallId,
        runId: input.runId,
        triggerIds: args.triggerIds as string[],
        team: typeof args.team === "string" ? args.team : undefined,
        definition:
          typeof args.definition === "string" ? args.definition : undefined,
        objective: String(args.objective),
        sourceTaskId:
          typeof args.sourceTaskId === "string" ? args.sourceTaskId : undefined,
        parentTaskId:
          typeof args.parentTaskId === "string" ? args.parentTaskId : undefined,
        traceId: typeof args.traceId === "string" ? args.traceId : undefined,
        handoffTriggerId:
          typeof args.handoffTriggerId === "string"
            ? args.handoffTriggerId
            : undefined,
        copyArtifactsFrom:
          typeof args.copyArtifactsFrom === "string"
            ? args.copyArtifactsFrom
            : undefined,
      });
    case "send_to_task":
      return tools.sendToTask({
        sessionId: input.sessionId,
        toolCallId: input.toolCallId,
        runId: input.runId,
        taskId: String(args.taskId),
        triggerIds: args.triggerIds as string[],
        steer: !!args.steer,
      });
    case "stop_task":
      return tools.stopTask({
        sessionId: input.sessionId,
        toolCallId: input.toolCallId,
        runId: input.runId,
        taskId: String(args.taskId),
      });
    case "reply":
      if (!(await input.store.inbox.existsForRun(String(args.triggerId), input.runId)))
        return {
          error:
            "Only reply to a trigger in the current Router Run; prior context is already processed",
        };
      return tools.reply({
        sessionId: input.sessionId,
        toolCallId: input.toolCallId,
        runId: input.runId,
        triggerId: String(args.triggerId),
        content: String(args.content),
      });
    default:
      return { error: `unknown tool ${name}` };
  }
}
