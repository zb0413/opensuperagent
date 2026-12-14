import type { AgentMemoryRecord } from "../storage/repos/agent-memories.js";

export const PITFALL_LIMITS = {
  maxPitfalls: 10,
  defaultPitfalls: 5,
  defaultBlockChars: 1200,
  maxBlockChars: 4000,
} as const;

const STOP_WORDS = new Set([
  "the", "and", "for", "with", "from", "that", "this", "error", "failed", "failure",
  "cannot", "could", "would", "have", "been", "into", "when", "then", "there", "here",
  "at", "by", "in", "on", "of", "to", "is", "it", "as", "a", "an",
]);

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

export function normalizeErrorText(text: string): string[] {
  const normalized = (text ?? "")
    .toLowerCase()
    .replace(/(?:[a-z]:)?[\\/][^\s"'`]+/g, " ")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g, " ")
    .replace(/\b\d{4}-\d{2}-\d{2}(?:[tT]\S+)?\b/g, " ")
    .replace(/\b\d+\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  if (!normalized) return [];
  return [...new Set(normalized.split(/\s+/).filter((token) => token.length > 2 && !STOP_WORDS.has(token)))];
}

export function errorFingerprint(text: string, toolName?: string): string {
  const tokens = normalizeErrorText(text);
  const parts = [toolName?.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-"), ...tokens.slice(0, 6)]
    .filter((part): part is string => !!part);
  return parts.join("-") || "general";
}

function recencyScore(record: AgentMemoryRecord): number {
  const timestamp = Date.parse(record.updatedAt);
  const ageDays = Number.isFinite(timestamp)
    ? Math.max(0, (Date.now() - timestamp) / 86_400_000)
    : 365;
  return Math.max(0, 30 - ageDays) * 6 + record.importance * 2 + Math.min(record.useCount, 20) * 0.5;
}

export interface PitfallRankOptions {
  error?: string;
  toolName?: string;
  limit?: number;
}

export function rankPitfalls(
  records: AgentMemoryRecord[],
  options: PitfallRankOptions = {},
): AgentMemoryRecord[] {
  const terms = normalizeErrorText(options.error ?? "");
  const toolName = options.toolName?.trim().toLowerCase();
  const scored = records
    .map((record) => {
      const haystack = `${record.key} ${record.title} ${record.content}`.toLowerCase();
      const matched = terms.filter((term) => haystack.includes(term)).length;
      if (terms.length > 0 && matched === 0) return null;
      const toolMatch = toolName && haystack.includes(toolName) ? 8 : 0;
      const score = matched * 8 + toolMatch + recencyScore(record);
      return { record, score };
    })
    .filter((item): item is { record: AgentMemoryRecord; score: number } => item !== null)
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return b.record.updatedAt.localeCompare(a.record.updatedAt);
    })
    .slice(0, clamp(options.limit ?? PITFALL_LIMITS.defaultPitfalls, 1, PITFALL_LIMITS.maxPitfalls))
    .map(({ record }) => record);
  return scored;
}

export interface PitfallBlockOptions extends PitfallRankOptions {
  maxChars?: number;
}

export function buildPitfallBlock(
  records: AgentMemoryRecord[],
  options: PitfallBlockOptions = {},
): string {
  const ranked = rankPitfalls(records, options);
  if (ranked.length === 0) return "";

  const budget = clamp(
    options.maxChars ?? PITFALL_LIMITS.defaultBlockChars,
    200,
    PITFALL_LIMITS.maxBlockChars,
  );
  const lines = [
    "## Relevant pitfalls",
    "Avoid these known failure paths and reuse the recorded resolutions.",
  ];
  let used = lines.join("\n").length;
  for (const record of ranked) {
    const line = `- [${record.key}] ${record.title}: ${record.content}`;
    if (used + line.length + 1 > budget) continue;
    lines.push(line);
    used += line.length + 1;
  }
  return lines.length > 2 ? lines.join("\n") : "";
}
