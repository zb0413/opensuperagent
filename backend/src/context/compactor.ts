import type { AgentMemoryService } from "../memory/service.js";
import type { CompactionCard } from "./types.js";
import { estimateTokens } from "./usage-monitor.js";

export const COMPACTION_MEMORY_PREFIX = "compaction:";
const MAX_CARD_CHARS = 4000;

export interface CompactionInput {
  service: AgentMemoryService;
  workspaceKey: string;
  sessionId: string;
  runId: string;
  /** Current user input / outstanding requirements to carry forward. */
  currentText: string;
  tokensPerChar: number;
  /** Assistant text produced before a response-length truncation (optional). */
  partialOutput?: string;
}

function clip(text: string, maxChars: number): string {
  const clean = text.trim();
  return clean.length > maxChars ? `${clean.slice(0, maxChars)}…` : clean;
}

/**
 * Aggregate durable decisions, pitfalls and workspace facts into a compact
 * state card, persist it to AgentMemory (stable per-session key), and return
 * the text to inject into the next dynamic system prompt.
 */
export async function buildCompactionCard(
  input: CompactionInput,
): Promise<CompactionCard> {
  const memoryKey = `${COMPACTION_MEMORY_PREFIX}${input.sessionId}`;
  const [facts, decisions, pitfalls] = await Promise.all([
    input.service.buildPromptBlock({
      workspaceKey: input.workspaceKey,
      maxChars: 1400,
    }),
    input.service.buildDecisionBlock({
      workspaceKey: input.workspaceKey,
      maxChars: 1200,
    }),
    input.service.buildPitfallBlock({
      workspaceKey: input.workspaceKey,
      maxChars: 1000,
    }),
  ]);

  const sections = [
    "## Compacted state",
    "Earlier conversation history was compacted. Preserve outstanding requirements below; do not repeat completed side effects.",
    decisions ? `### Decisions\n${decisions}` : "",
    pitfalls ? `### Pitfalls\n${pitfalls}` : "",
    facts ? `### Workspace facts\n${facts}` : "",
    input.currentText.trim()
      ? `### Outstanding requirements\n${clip(input.currentText, 1200)}`
      : "",
    input.partialOutput?.trim()
      ? `### Partial output before truncation\n${clip(input.partialOutput, 1200)}`
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  const text = clip(sections, MAX_CARD_CHARS);

  await input.service.save({
    workspaceKey: input.workspaceKey,
    key: memoryKey,
    title: `Context compaction (${input.runId})`,
    content: text,
    source: "context-compactor",
    kind: "fact",
    sessionId: input.sessionId,
    runId: input.runId,
    importance: 9,
  });

  return {
    text,
    memoryKey,
    estimatedTokens: estimateTokens(text, input.tokensPerChar),
    createdAt: new Date().toISOString(),
  };
}

/** Format an already-built card for injection into a system prompt. */
export function compactionBlock(card: CompactionCard): string {
  return `The conversation has been compacted. Carry forward this state without repeating completed work.\n\n${card.text}`;
}
