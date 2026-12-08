import type { ChatTool } from "../llm/types.js";
import type { AgentMemoryService } from "./service.js";

export const MEMORY_CHAT_TOOLS: ChatTool[] = [
  {
    type: "function",
    function: {
      name: "memory_save",
      description:
        "Persist a durable fact for this workspace. Use key to update an existing memory.",
      parameters: {
        type: "object",
        properties: {
          key: { type: "string" },
          title: { type: "string" },
          content: { type: "string" },
          importance: { type: "number" },
        },
        required: ["content"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "memory_recall",
      description:
        "Search persisted workspace memories by keywords and return the most relevant ones.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string" },
          limit: { type: "number" },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "memory_delete",
      description: "Delete one workspace memory by id or key.",
      parameters: {
        type: "object",
        properties: {
          id: { type: "string" },
          key: { type: "string" },
        },
        additionalProperties: false,
      },
    },
  },
];

const MEMORY_TOOL_NAMES = new Set(MEMORY_CHAT_TOOLS.map((tool) => tool.function.name));

export function isMemoryTool(name: string): boolean {
  return MEMORY_TOOL_NAMES.has(name);
}

export interface MemoryToolResult {
  details: { result: Record<string, unknown> };
  content: { type: "text"; text: string }[];
}

export interface ExecuteMemoryToolInput {
  name: string;
  args: Record<string, unknown>;
  service: AgentMemoryService;
  workspaceKey: string;
  sessionId: string;
  runId: string;
}

function stringArg(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function numberArg(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function result(details: Record<string, unknown>): MemoryToolResult {
  return {
    details: { result: details },
    content: [{ type: "text", text: JSON.stringify(details) }],
  };
}

export async function executeMemoryTool(input: ExecuteMemoryToolInput): Promise<MemoryToolResult> {
  const { name, args, service, workspaceKey, sessionId, runId } = input;
  if (name === "memory_save") {
    const content = stringArg(args.content);
    if (!content) throw new Error("memory_save requires content");
    const record = await service.save({
      workspaceKey,
      key: stringArg(args.key),
      title: stringArg(args.title),
      content,
      source: "agent",
      sessionId,
      runId,
      importance: numberArg(args.importance),
    });
    return result({
      ok: true,
      id: record.id,
      key: record.key,
      title: record.title,
      updatedAt: record.updatedAt,
    });
  }

  if (name === "memory_recall") {
    const records = await service.recall({
      workspaceKey,
      query: stringArg(args.query),
      limit: numberArg(args.limit),
      trackUsage: true,
    });
    const details = { ok: true, count: records.length };
    const text = records.length
      ? records
          .map((record) => `- [${record.key}] ${record.title}: ${record.content}`)
          .join("\n")
      : "No workspace memories found.";
    return {
      details: { result: details },
      content: [{ type: "text", text }],
    };
  }

  if (name === "memory_delete") {
    const deleted = await service.remove({
      workspaceKey,
      id: stringArg(args.id),
      key: stringArg(args.key),
    });
    return result({ ok: deleted });
  }

  throw new Error(`Unknown memory tool: ${name}`);
}

export function sanitizeMemoryToolResult(toolName: string, result: unknown): unknown {
  if (!isMemoryTool(toolName)) return result;
  if (result && typeof result === "object") {
    return { ...(result as Record<string, unknown>), contentOmitted: true };
  }
  return { tool: toolName, contentOmitted: true };
}

export function sanitizeMemoryToolArgs(toolName: string, args: unknown): unknown {
  if (!isMemoryTool(toolName) || !args || typeof args !== "object") return args;
  const object = args as Record<string, unknown>;
  if (toolName === "memory_save") {
    return {
      key: object.key,
      title: object.title,
      importance: object.importance,
      contentOmitted: true,
    };
  }
  if (toolName === "memory_recall") {
    return { query: object.query, limit: object.limit };
  }
  return { id: object.id, key: object.key };
}
