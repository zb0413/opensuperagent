import type { AgentMemoryRecord } from "../storage/repos/agent-memories.js";

export const DECISION_LIMITS = {
  maxDecisions: 20,
  defaultDecisions: 8,
  defaultBlockChars: 1600,
  maxBlockChars: 4000,
} as const;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

function topicOf(record: AgentMemoryRecord): string {
  return record.key.startsWith("decision:") ? record.key.slice("decision:".length) : record.key;
}

function topicGroup(record: AgentMemoryRecord): string {
  return topicOf(record).trim().toLowerCase().replace(/\s+/g, "-");
}

function recencyScore(record: AgentMemoryRecord): number {
  const timestamp = Date.parse(record.updatedAt);
  const ageDays = Number.isFinite(timestamp)
    ? Math.max(0, (Date.now() - timestamp) / 86_400_000)
    : 365;
  return Math.max(0, 30 - ageDays) * 10 + record.importance * 2 + Math.min(record.useCount, 20) * 0.1;
}

export interface DecisionBlockOptions {
  limit?: number;
  maxChars?: number;
}

export function rankDecisions(
  records: AgentMemoryRecord[],
  limit: number = DECISION_LIMITS.defaultDecisions,
): AgentMemoryRecord[] {
  const latestByTopic = new Map<string, AgentMemoryRecord>();
  for (const record of records) {
    const group = topicGroup(record);
    const previous = latestByTopic.get(group);
    if (
      !previous ||
      record.updatedAt > previous.updatedAt ||
      (record.updatedAt === previous.updatedAt && record.importance > previous.importance)
    )
      latestByTopic.set(group, record);
  }

  return [...latestByTopic.values()]
    .map((record) => ({ record, score: recencyScore(record) }))
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return b.record.updatedAt.localeCompare(a.record.updatedAt);
    })
    .slice(0, clamp(limit, 1, DECISION_LIMITS.maxDecisions))
    .map(({ record }) => record);
}

export function buildDecisionBlock(
  records: AgentMemoryRecord[],
  options: DecisionBlockOptions = {},
): string {
  const ranked = rankDecisions(records, options.limit ?? DECISION_LIMITS.defaultDecisions);
  if (ranked.length === 0) return "";

  const budget = clamp(
    options.maxChars ?? DECISION_LIMITS.defaultBlockChars,
    200,
    DECISION_LIMITS.maxBlockChars,
  );
  const lines = [
    "## Active decisions",
    "Use the newest decision for each topic; older entries on the same topic are superseded.",
  ];
  let used = lines.join("\n").length;
  for (const record of ranked) {
    const topic = topicOf(record).replace(/[-_]+/g, " ");
    const line = `- [${topic}] ${record.content}`;
    if (used + line.length + 1 > budget) continue;
    lines.push(line);
    used += line.length + 1;
  }
  return lines.length > 2 ? lines.join("\n") : "";
}
