import type { ChatTool } from "../llm/types.js";
import type { AgentMemoryService } from "./service.js";
import type { AgentMemoryKind } from "./types.js";

export const MEMORY_CHAT_TOOLS: ChatTool[] = [
  {
    type: "function",
    function: {
      name: "memory_save",
      description:
        "Persist a durable fact for this workspace. Use key to update an existing memory. Save stable facts, confirmed decisions, or reusable conventions; do not save transient progress.",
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
      name: "memory_decision_save",
      description:
        "Persist a confirmed decision for this workspace. Newer decisions on the same topic supersede older ones and are summarized at agent startup to keep execution aligned.",
      parameters: {
        type: "object",
        properties: {
          topic: { type: "string" },
          decision: { type: "string" },
          rationale: { type: "string" },
          key: { type: "string" },
          importance: { type: "number" },
        },
        required: ["decision"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "memory_pitfall_save",
      description:
        "Persist a resolved failure as a reusable lesson: what went wrong and what avoided it. Pitfalls are recalled automatically when a similar error happens again.",
      parameters: {
        type: "object",
        properties: {
          error: { type: "string" },
          resolution: { type: "string" },
          toolName: { type: "string" },
          key: { type: "string" },
          importance: { type: "number" },
        },
        required: ["error", "resolution"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "memory_recall",
      description:
        "Search persisted workspace memories by keywords and return the most relevant ones. Call at the start of a task or whenever prior workspace facts could help.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string" },
          kind: { type: "string", enum: ["fact", "decision", "pitfall"] },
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
      description:
        "Delete one workspace memory by id or key. Use only when explicitly asked or when a stored fact is clearly obsolete.",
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

export const MEMORY_TOOL_GUIDELINES: Record<string, string[]> = {
  memory_save: [
    "Use memory_save when the user confirms a durable preference or decision, or when you discover a stable, reusable workspace fact.",
    "Do not use memory_save for transient progress, guesses, or anything already recorded in files.",
  ],
  memory_decision_save: [
    "Call memory_decision_save when the user confirms a durable direction, architecture choice, or convention that should steer later runs.",
    "Write only the latest conclusion for a topic; newer decisions automatically supersede older ones.",
  ],
  memory_pitfall_save: [
    "Call memory_pitfall_save after an error is resolved; record the error and the resolution that actually worked.",
    "Do not store transient stack traces, secrets, or guesses; summarize the reusable lesson.",
  ],
  memory_recall: [
    "Use memory_recall at the start of a task and whenever prior workspace facts could change the answer; pass short keywords.",
    "If memory_recall returns no matches, continue normally instead of inventing remembered facts.",
  ],
  memory_delete: [
    "Use memory_delete only when the user asks to remove a memory or a saved fact is demonstrably obsolete.",
  ],
};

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

function kindArg(value: unknown): AgentMemoryKind | undefined {
  return value === "fact" || value === "decision" || value === "pitfall"
    ? value
    : undefined;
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

  if (name === "memory_decision_save") {
    const decision = stringArg(args.decision);
    if (!decision) throw new Error("memory_decision_save requires decision");
    const record = await service.saveDecision({
      workspaceKey,
      topic: stringArg(args.topic),
      decision,
      rationale: stringArg(args.rationale),
      key: stringArg(args.key),
      source: "agent-decision",
      sessionId,
      runId,
      importance: numberArg(args.importance),
    });
    return result({
      ok: true,
      id: record.id,
      key: record.key,
      topic: record.title,
      updatedAt: record.updatedAt,
    });
  }

  if (name === "memory_pitfall_save") {
    const error = stringArg(args.error);
    const resolution = stringArg(args.resolution);
    if (!error || !resolution)
      throw new Error("memory_pitfall_save requires error and resolution");
    const record = await service.savePitfall({
      workspaceKey,
      error,
      resolution,
      toolName: stringArg(args.toolName),
      key: stringArg(args.key),
      source: "agent-pitfall",
      sessionId,
      runId,
      importance: numberArg(args.importance),
    });
    return result({
      ok: true,
      id: record.id,
      key: record.key,
      updatedAt: record.updatedAt,
    });
  }

  if (name === "memory_recall") {
    const records = await service.recall({
      workspaceKey,
      query: stringArg(args.query),
      kind: kindArg(args.kind),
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

const MEMORY_CONTENT_FIELDS = new Set([
  "content",
  "body",
  "text",
  "raw",
  "stdout",
  "stderr",
]);

function omitMemoryContent(value: unknown, depth = 0): unknown {
  if (!value || typeof value !== "object" || depth > 8) return value;
  if (Array.isArray(value))
    return value.map((item) => omitMemoryContent(item, depth + 1));
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value))
    if (!MEMORY_CONTENT_FIELDS.has(key))
      result[key] = omitMemoryContent(item, depth + 1);
  return result;
}

export function sanitizeMemoryToolResult(toolName: string, result: unknown): unknown {
  if (!isMemoryTool(toolName)) return result;
  const stripped = omitMemoryContent(result);
  if (stripped && typeof stripped === "object") {
    return { ...(stripped as Record<string, unknown>), contentOmitted: true };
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
  if (toolName === "memory_decision_save") {
    return {
      topic: object.topic,
      key: object.key,
      importance: object.importance,
      contentOmitted: true,
    };
  }
  if (toolName === "memory_pitfall_save") {
    return {
      toolName: object.toolName,
      key: object.key,
      importance: object.importance,
      contentOmitted: true,
    };
  }
  if (toolName === "memory_recall") {
    return { query: object.query, kind: object.kind, limit: object.limit };
  }
  return { id: object.id, key: object.key };
}
