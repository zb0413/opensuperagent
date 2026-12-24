/**
 * Tool-result governor: keeps exploration tool output from ballooning the
 * model context and discourages redundant tool calls.
 *
 * Three mechanisms, all applied at the facade guardTool exit (after execution,
 * before the result is assembled into model content):
 *  1. Truncation — text results above `maxResultChars` keep a head+tail window
 *     and carry a notice telling the model how to re-read precisely.
 *  2. Run-scoped dedupe — identical read-like calls within a Run return the
 *     cached result (with a duplicate warning) instead of re-executing; any
 *     non-read tool execution clears that Run's cache so results stay fresh.
 *  3. Failure feedback — thrown tool errors are re-thrown with a structured,
 *     actionable message so the model is less likely to blindly retry.
 *
 * Pure logic, no SDK imports: results are handled through a structural type
 * compatible with both the Pi and Pizza tool definitions.
 */

export interface ToolResultGovernorLimits {
  /** Max characters of a single tool result kept in the model context. */
  maxResultChars: number;
  /** Fraction of the budget kept from the head of the result. */
  headRatio: number;
  /** Fraction of the budget kept from the tail of the result. */
  tailRatio: number;
  /** Cache identical read-like calls within a Run. */
  dedupeEnabled: boolean;
  /** Max cached read results per Run. */
  dedupeCacheSize: number;
}

export const DEFAULT_TOOL_RESULT_LIMITS: ToolResultGovernorLimits = {
  maxResultChars: 12_000,
  headRatio: 0.6,
  tailRatio: 0.2,
  dedupeEnabled: true,
  dedupeCacheSize: 32,
};

export function resolveToolResultLimits(
  config?: Partial<ToolResultGovernorLimits>,
): ToolResultGovernorLimits {
  if (!config) return { ...DEFAULT_TOOL_RESULT_LIMITS };
  const merged = { ...DEFAULT_TOOL_RESULT_LIMITS, ...config };
  if (merged.headRatio + merged.tailRatio > 0.9) {
    return { ...merged, headRatio: 0.6, tailRatio: 0.2 };
  }
  return merged;
}

/** Structural subset of both SDK tool results that the governor touches. */
export interface GovernableToolResult {
  content: Array<{ type: string; text?: string }>;
  details?: unknown;
  isError?: boolean;
}

export interface GovernInput<T extends GovernableToolResult = GovernableToolResult> {
  runId: string;
  /** Model-facing tool name (`read`, `_osa_read`, `cli`, `mcp__srv__tool`). */
  toolName: string;
  /** Sub-command for CLI-style tools (Pizza routes everything through `cli`). */
  commandName?: string;
  /** Raw tool arguments; used as the dedupe cache key. */
  args?: unknown;
  result: T;
}

const DUPLICATE_NOTICE = "[duplicate-call] This exact read was already executed earlier in this Run; the cached result follows. Do not repeat the same call — use the cached output, or narrow the request (offset/limit, or a grep-style search) if you need something specific.";

/** Build the model-facing text for a cache hit (call skipped entirely). */
export function duplicateNotice(cachedText: string): string {
  return `${DUPLICATE_NOTICE}\n\n${cachedText}`;
}

const TRUNCATED_HINT_READ =
  "Re-read with offset/limit to target the section you need, or use a search tool to locate it first.";
const TRUNCATED_HINT_SHELL =
  "Narrow the command (grep, head, tail, or a specific path) instead of dumping everything again.";

/** Tools whose results are worth caching: pure exploration reads. */
export function isReadOnlyTool(toolName: string, commandName?: string): boolean {
  const name = (commandName ?? toolName).toLowerCase();
  return (
    name === "read" ||
    name === "_read" ||
    name === "_osa_read" ||
    name.endsWith("__read")
  );
}

/** Submit tools carry the final deliverable and must never be truncated. */
export function isSubmitTool(toolName: string, commandName?: string): boolean {
  const name = (commandName ?? toolName).toLowerCase();
  return name === "_submit_result";
}

function truncationHint(toolName: string, commandName?: string): string {
  const name = (commandName ?? toolName).toLowerCase();
  if (name.includes("shell") || name.includes("bash") || name.includes("powershell") || name === "cli") {
    return TRUNCATED_HINT_SHELL;
  }
  return TRUNCATED_HINT_READ;
}

export function truncateResultText(
  text: string,
  limits: ToolResultGovernorLimits,
  hint: string,
): { text: string; truncated: boolean; originalChars: number } {
  const originalChars = text.length;
  if (originalChars <= limits.maxResultChars) {
    return { text, truncated: false, originalChars };
  }
  const head = Math.max(
    0,
    Math.floor(limits.maxResultChars * limits.headRatio),
  );
  const tail = Math.max(0, Math.floor(limits.maxResultChars * limits.tailRatio));
  const omitted = originalChars - head - tail;
  const notice = `\n\n[truncated] Result is ${originalChars} chars; showing first ${head} and last ${tail}. ${omitted} middle chars omitted. ${hint}`;
  return {
    text: `${text.slice(0, head)}\n[... ${omitted} chars omitted ...]${text.slice(originalChars - tail)}${notice}`,
    truncated: true,
    originalChars,
  };
}

/** Stable key for identical-call detection (tool + serialized args). */
function dedupeKey(toolName: string, args: unknown): string {
  let serialized: string;
  try {
    serialized = JSON.stringify(args ?? {}, (_, value) =>
      typeof value === "string" ? value.trim() : value,
    );
  } catch {
    serialized = String(args);
  }
  return `${toolName}::${serialized}`;
}

/**
 * Failure feedback: a structured, actionable error message. Thrown from
 * guardTool so the SDK marks the tool result as an error, but with guidance
 * that discourages verbatim retries.
 */
export function formatToolError(
  toolName: string,
  args: unknown,
  error: unknown,
): Error {
  const message = error instanceof Error ? error.message : String(error);
  const hints: string[] = [
    "Do not retry the exact same call verbatim; change the approach or arguments.",
  ];
  const lowered = message.toLowerCase();
  if (
    lowered.includes("enoent") ||
    lowered.includes("no such file") ||
    lowered.includes("not found") ||
    lowered.includes("does not exist")
  ) {
    hints.push(
      "The path likely does not exist: list the directory first (ls) and use workspace-relative paths.",
    );
  } else if (
    lowered.includes("permission") ||
    lowered.includes("eacces") ||
    lowered.includes("denied")
  ) {
    hints.push(
      "Access was denied: check that the path is inside the workspace and the operation is allowed for this role.",
    );
  } else if (
    lowered.includes("invalid") ||
    lowered.includes("expected") ||
    lowered.includes("arguments")
  ) {
    let argSummary = "";
    try {
      argSummary = JSON.stringify(args ?? {});
    } catch {
      argSummary = String(args);
    }
    hints.push(
      `Arguments were rejected. Inspect the tool schema and fix the arguments (received: ${argSummary.slice(0, 300)}).`,
    );
  } else if (
    lowered.includes("timeout") ||
    lowered.includes("timed out")
  ) {
    hints.push(
      "The command timed out: reduce its scope or output size instead of re-running it unchanged.",
    );
  }
  return new Error(
    `[tool:${toolName}] failed: ${message}\nHints: ${hints.join(" ")}`,
    { cause: error instanceof Error ? error : undefined },
  );
}

/**
 * Per-factory governor instance. The cache is keyed by Run so parallel
 * sessions never share state; mutating calls invalidate their Run's cache.
 */
export class ToolResultGovernor {
  private readonly runs = new Map<string, Map<string, string>>();
  /** Bound the number of Runs retained by a long-lived facade. */
  private static readonly MAX_RUNS = 64;

  constructor(private readonly limits: ToolResultGovernorLimits) {}

  /**
   * Check for an identical read before executing it. Returns the cached text
   * (already truncated) on a hit, so the facade can skip tool execution.
   */
  peekRead(
    runId: string,
    toolName: string,
    args: unknown,
    commandName?: string,
  ): string | undefined {
    if (!this.limits.dedupeEnabled || !runId) return undefined;
    if (!isReadOnlyTool(toolName, commandName)) return undefined;
    const cache = this.runs.get(runId);
    if (!cache) return undefined;
    const key = dedupeKey(toolName, args);
    const cached = cache.get(key);
    if (cached === undefined) return undefined;
    cache.delete(key);
    cache.set(key, cached);
    return cached;
  }

  /** Apply truncation + dedupe to a successful tool result in place. */
  govern<T extends GovernableToolResult>(input: GovernInput<T>): T {
    const { runId, toolName, commandName, args, result } = input;
    try {
      if (isSubmitTool(toolName, commandName)) return result;
      const readOnly = isReadOnlyTool(toolName, commandName);
      if (!readOnly) {
        // Any non-read call may change state: drop cached reads for this Run.
        this.runs.get(runId)?.clear();
      }
      const governed = this.truncateResult(toolName, commandName, result);
      if (
        !this.limits.dedupeEnabled ||
        !runId ||
        !readOnly ||
        result.isError
      ) {
        return governed;
      }
      const cache = this.runs.get(runId) ?? new Map<string, string>();
      const key = dedupeKey(toolName, args);
      const cached = cache.get(key);
      if (cached !== undefined) {
        // Move to the end to keep LRU ordering in a Map.
        cache.delete(key);
        cache.set(key, cached);
        return {
          ...governed,
          content: [{ type: "text", text: duplicateNotice(cached) }],
        } as T;
      }
      const text = governed.content
        .filter((b) => b.type === "text" && typeof b.text === "string")
        .map((b) => b.text)
        .join("\n");
      if (text && cache.size >= this.limits.dedupeCacheSize) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
      if (text) cache.set(key, text);
      if (!this.runs.has(runId)) {
        if (this.runs.size >= ToolResultGovernor.MAX_RUNS) {
          const oldest = this.runs.keys().next().value;
          if (oldest !== undefined) this.runs.delete(oldest);
        }
        this.runs.set(runId, cache);
      }
      return governed;
    } catch {
      // The governor must never break the tool chain; degrade to raw result.
      return result;
    }
  }

  /** Drop cached reads for a Run (used when the Run ends or state changes). */
  invalidateRun(runId: string): void {
    this.runs.delete(runId);
  }

  private truncateResult<T extends GovernableToolResult>(
    toolName: string,
    commandName: string | undefined,
    result: T,
  ): T {
    if (isSubmitTool(toolName, commandName)) return result;
    let changed = false;
    const content = result.content.map((block) => {
      if (block.type !== "text" || typeof block.text !== "string") return block;
      const { text, truncated } = truncateResultText(
        block.text,
        this.limits,
        truncationHint(toolName, commandName),
      );
      if (!truncated) return block;
      changed = true;
      return { ...block, text };
    });
    return changed ? ({ ...result, content } as T) : result;
  }
}
