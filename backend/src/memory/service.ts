import { newId } from "../ids.js";
import {
  AgentMemoryRepo,
  type AgentMemoryRecord,
  type WorkspaceSummary,
} from "../storage/repos/agent-memories.js";
import { normalizeWorkspaceKey } from "./workspace.js";
import type {
  AgentMemoryKind,
  PitfallQuery,
  SaveDecisionInput,
  SavePitfallInput,
} from "./types.js";
import {
  buildDecisionBlock as buildDecisionBlockFrom,
  DECISION_LIMITS,
} from "./decision-memory.js";
import {
  buildPitfallBlock as buildPitfallBlockFrom,
  errorFingerprint,
  PITFALL_LIMITS,
  rankPitfalls,
} from "./pitfall-memory.js";

export const MEMORY_LIMITS = {
  maxMemoriesPerWorkspace: 200,
  maxCandidates: 200,
  maxTitleChars: 200,
  maxKeyChars: 120,
  maxContentChars: 4000,
  maxPromptChars: 8000,
  maxPromptMemories: 10,
  defaultPromptMemories: 5,
  defaultPromptChars: 2000,
} as const;

export interface SaveMemoryInput {
  workspaceKey: string;
  key?: string;
  title?: string;
  content: string;
  source?: string;
  kind?: AgentMemoryKind;
  sessionId?: string;
  runId?: string;
  importance?: number;
}

export interface RecallMemoryInput {
  workspaceKey: string;
  query?: string;
  kind?: AgentMemoryKind;
  limit?: number;
  trackUsage?: boolean;
}

export interface DecisionBlockInput {
  workspaceKey: string;
  limit?: number;
  maxChars?: number;
}

export interface PromptMemoryInput {
  workspaceKey: string;
  query?: string;
  limit?: number;
  maxChars?: number;
}

export interface DeleteMemoryInput {
  workspaceKey: string;
  id?: string;
  key?: string;
}

export interface ListMemoryInput {
  workspaceKey?: string;
}

export interface UpdateMemoryInput {
  workspaceKey: string;
  id: string;
  key?: string;
  title?: string;
  content?: string;
  importance?: number;
}

export class MemoryError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "MemoryError";
  }
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

function cleanText(value: string | undefined, maxChars: number): string {
  return (value ?? "").trim().slice(0, maxChars);
}

function score(record: AgentMemoryRecord, terms: string[], haystack: string): number {
  const matched = terms.reduce((count, term) => count + (haystack.includes(term) ? 1 : 0), 0);
  const timestamp = Date.parse(record.updatedAt);
  const ageDays = Number.isFinite(timestamp)
    ? Math.max(0, (Date.now() - timestamp) / 86_400_000)
    : 365;
  const recency = Math.max(0, 10 - ageDays);
  return matched * 6 + record.importance * 2 + recency + Math.min(record.useCount, 20) * 0.5;
}

function normalizeKind(value: AgentMemoryKind | undefined): AgentMemoryKind {
  if (!value) return "fact";
  if (value === "fact" || value === "decision" || value === "pitfall") return value;
  throw new MemoryError("Invalid memory kind.", 400);
}

function prefixedKey(kind: AgentMemoryKind, key: string): string {
  if (kind === "fact" || key.startsWith(`${kind}:`)) return key;
  return `${kind}:${key}`;
}

export class AgentMemoryService {
  private readonly decisionBlockCache = new Map<string, string>();

  constructor(
    private readonly repo: AgentMemoryRepo = new AgentMemoryRepo(),
    private readonly redact: (message: string) => string = (message) => message,
  ) {}

  resolveWorkspaceKey(cwd?: string): string {
    return normalizeWorkspaceKey(cwd);
  }

  async list(input: ListMemoryInput = {}): Promise<AgentMemoryRecord[]> {
    const workspaceKey = this.resolveWorkspaceKey(input.workspaceKey);
    const records = await this.repo.listAll(
      workspaceKey,
      MEMORY_LIMITS.maxMemoriesPerWorkspace,
    );
    return records.map((record) => ({
      ...record,
      title: this.redact(record.title),
      content: this.redact(record.content),
    }));
  }

  async listWorkspaces(): Promise<WorkspaceSummary[]> {
    return this.repo.listWorkspaces();
  }

  async save(input: SaveMemoryInput): Promise<AgentMemoryRecord> {
    const workspaceKey = this.resolveWorkspaceKey(input.workspaceKey);
    const content = this.redact(
      cleanText(input.content, MEMORY_LIMITS.maxContentChars),
    );
    if (!content) throw new Error("Memory content is required.");

    const title = this.redact(
      cleanText(input.title, MEMORY_LIMITS.maxTitleChars) ||
        content.slice(0, MEMORY_LIMITS.maxTitleChars),
    );
    const kind = normalizeKind(input.kind);
    const keyBudget = MEMORY_LIMITS.maxKeyChars - (kind === "fact" ? 0 : kind.length + 1);
    const key = prefixedKey(kind, cleanText(input.key, keyBudget) || newId("mem"));
    const importance = clamp(input.importance ?? 5, 0, 10);

    const record = await this.repo.save({
      workspaceKey,
      key,
      title,
      content,
      source: cleanText(input.source, 80) || "agent",
      kind,
      sessionId: input.sessionId ?? null,
      runId: input.runId ?? null,
      importance,
    });
    await this.repo.prune(workspaceKey, MEMORY_LIMITS.maxMemoriesPerWorkspace);
    this.decisionBlockCache.delete(workspaceKey);
    return record;
  }

  async create(input: SaveMemoryInput): Promise<AgentMemoryRecord> {
    const workspaceKey = this.resolveWorkspaceKey(input.workspaceKey);
    const kind = normalizeKind(input.kind);
    const keyBudget = MEMORY_LIMITS.maxKeyChars - (kind === "fact" ? 0 : kind.length + 1);
    const rawKey = cleanText(input.key, keyBudget);
    const key = rawKey ? prefixedKey(kind, rawKey) : "";
    if (key && (await this.repo.getByKey(workspaceKey, key))) {
      throw new MemoryError("Memory key already exists.", 409);
    }
    return this.save(input);
  }

  async update(input: UpdateMemoryInput): Promise<AgentMemoryRecord | null> {
    const workspaceKey = this.resolveWorkspaceKey(input.workspaceKey);
    const existing = await this.repo.getById(workspaceKey, input.id.trim());
    if (!existing) return null;

    const key =
      input.key === undefined
        ? existing.key
        : cleanText(input.key, MEMORY_LIMITS.maxKeyChars);
    if (!key) throw new MemoryError("Memory key is required.", 400);
    if (key !== existing.key && (await this.repo.getByKey(workspaceKey, key))) {
      throw new MemoryError("Memory key already exists.", 409);
    }

    const content =
      input.content === undefined
        ? existing.content
        : this.redact(cleanText(input.content, MEMORY_LIMITS.maxContentChars));
    if (!content) throw new MemoryError("Memory content is required.", 400);

    const title =
      input.title === undefined
        ? existing.title
        : this.redact(cleanText(input.title, MEMORY_LIMITS.maxTitleChars)) ||
          content.slice(0, MEMORY_LIMITS.maxTitleChars);
    const importance =
      input.importance === undefined
        ? existing.importance
        : clamp(input.importance, 0, 10);

    const record = await this.repo.updateById(workspaceKey, existing.id, {
      key,
      title,
      content,
      importance,
    });
    this.decisionBlockCache.delete(workspaceKey);
    return record
      ? {
          ...record,
          title: this.redact(record.title),
          content: this.redact(record.content),
        }
      : null;
  }

  async recall(input: RecallMemoryInput): Promise<AgentMemoryRecord[]> {
    const workspaceKey = this.resolveWorkspaceKey(input.workspaceKey);
    const limit = clamp(input.limit ?? MEMORY_LIMITS.defaultPromptMemories, 1, MEMORY_LIMITS.maxPromptMemories);
    const candidates = await this.repo.listCandidates(
      workspaceKey,
      MEMORY_LIMITS.maxCandidates,
      input.kind === undefined ? undefined : normalizeKind(input.kind),
    );
    const terms = (input.query ?? "")
      .toLowerCase()
      .split(/\s+/)
      .map((term) => term.trim())
      .filter(Boolean);

    const scored = candidates
      .map((record) => {
        const haystack = `${record.key} ${record.title} ${record.content}`.toLowerCase();
        if (terms.some((term) => !haystack.includes(term))) return null;
        return { record, score: score(record, terms, haystack) };
      })
      .filter((item): item is { record: AgentMemoryRecord; score: number } => item !== null)
      .sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        return b.record.updatedAt.localeCompare(a.record.updatedAt);
      })
      .slice(0, limit)
      .map(({ record }) => ({
        ...record,
        title: this.redact(record.title),
        content: this.redact(record.content),
      }));

    if (input.trackUsage) {
      await this.repo.touch(scored.map((record) => record.id));
    }
    return scored;
  }

  async buildPromptBlock(input: PromptMemoryInput): Promise<string> {
    const records = await this.recall({
      workspaceKey: input.workspaceKey,
      query: input.query,
      limit: clamp(
        input.limit ?? MEMORY_LIMITS.defaultPromptMemories,
        1,
        MEMORY_LIMITS.maxPromptMemories,
      ),
    });
    if (records.length === 0) return "";

    const budget = clamp(
      input.maxChars ?? MEMORY_LIMITS.defaultPromptChars,
      200,
      MEMORY_LIMITS.maxPromptChars,
    );
    const lines = [
      "## Workspace memory",
      "Persisted facts for this workspace. Use them only when relevant; ignore them if they conflict with newer instructions.",
    ];
    let used = lines.join("\n").length;
    for (const record of records) {
      const line = `- [${record.key}] ${record.title}: ${record.content}`;
      if (used + line.length + 1 > budget) break;
      lines.push(line);
      used += line.length + 1;
    }
    return lines.length > 2 ? lines.join("\n") : "";
  }

  async saveDecision(input: SaveDecisionInput): Promise<AgentMemoryRecord> {
    const decision = cleanText(input.decision, MEMORY_LIMITS.maxContentChars);
    if (!decision) throw new MemoryError("Decision is required.", 400);
    const topic = cleanText(input.topic, 80) || cleanText(decision, 40);
    const rationale = cleanText(input.rationale, MEMORY_LIMITS.maxContentChars);
    const content = [decision, rationale ? `Rationale: ${rationale}` : ""]
      .filter(Boolean)
      .join("\n");
    return this.save({
      workspaceKey: input.workspaceKey,
      key: input.key ?? topic,
      title: topic,
      content,
      kind: "decision",
      source: cleanText(input.source, 80) || "agent-decision",
      sessionId: input.sessionId,
      runId: input.runId,
      importance: input.importance ?? 8,
    });
  }

  async buildDecisionBlock(input: DecisionBlockInput): Promise<string> {
    const workspaceKey = this.resolveWorkspaceKey(input.workspaceKey);
    const useCache = input.limit === undefined && input.maxChars === undefined;
    const cached = useCache ? this.decisionBlockCache.get(workspaceKey) : undefined;
    if (cached !== undefined) return cached;

    const records = await this.repo.listCandidates(
      workspaceKey,
      MEMORY_LIMITS.maxCandidates,
      "decision",
    );
    const block = buildDecisionBlockFrom(
      records.map((record) => ({
        ...record,
        title: this.redact(record.title),
        content: this.redact(record.content),
      })),
      {
        limit: input.limit ?? DECISION_LIMITS.defaultDecisions,
        maxChars: input.maxChars ?? DECISION_LIMITS.defaultBlockChars,
      },
    );
    if (block && useCache) this.decisionBlockCache.set(workspaceKey, block);
    return block;
  }

  async savePitfall(input: SavePitfallInput): Promise<AgentMemoryRecord> {
    const error = cleanText(input.error, 1200);
    const resolution = cleanText(input.resolution, 2600);
    if (!error || !resolution)
      throw new MemoryError("Pitfall error and resolution are required.", 400);
    const toolName = cleanText(input.toolName, 40)
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-");
    const key = input.key ?? `${toolName || "general"}:${errorFingerprint(error, toolName)}`;
    const title = `${error.slice(0, 120)}${toolName ? ` (${toolName})` : ""}`;
    const content = `Error: ${error}\nResolution: ${resolution}`;
    return this.save({
      workspaceKey: input.workspaceKey,
      key,
      title,
      content,
      kind: "pitfall",
      source: cleanText(input.source, 80) || "agent-pitfall",
      sessionId: input.sessionId,
      runId: input.runId,
      importance: input.importance ?? 7,
    });
  }

  async recallPitfalls(input: PitfallQuery): Promise<AgentMemoryRecord[]> {
    const workspaceKey = this.resolveWorkspaceKey(input.workspaceKey);
    const limit = clamp(
      input.limit ?? PITFALL_LIMITS.defaultPitfalls,
      1,
      PITFALL_LIMITS.maxPitfalls,
    );
    const candidates = await this.repo.listCandidates(
      workspaceKey,
      MEMORY_LIMITS.maxCandidates,
      "pitfall",
    );
    const ranked = rankPitfalls(candidates, {
      error: input.error,
      toolName: input.toolName,
      limit,
    });
    if (input.trackUsage) await this.repo.touch(ranked.map((record) => record.id));
    return ranked.map((record) => ({
      ...record,
      title: this.redact(record.title),
      content: this.redact(record.content),
    }));
  }

  async buildPitfallBlock(input: PitfallQuery): Promise<string> {
    const records = await this.recallPitfalls({ ...input, trackUsage: false });
    return buildPitfallBlockFrom(records, {
      error: input.error,
      toolName: input.toolName,
      limit: input.limit,
      maxChars: input.maxChars,
    });
  }

  async remove(input: DeleteMemoryInput): Promise<boolean> {
    const workspaceKey = this.resolveWorkspaceKey(input.workspaceKey);
    const deleted = input.id?.trim()
      ? await this.repo.deleteById(workspaceKey, input.id.trim())
      : input.key?.trim()
        ? await this.repo.deleteByKey(workspaceKey, input.key.trim())
        : false;
    if (deleted) this.decisionBlockCache.delete(workspaceKey);
    return deleted;
  }
}
