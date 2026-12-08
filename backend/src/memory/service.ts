import { newId } from "../ids.js";
import {
  AgentMemoryRepo,
  type AgentMemoryRecord,
} from "../storage/repos/agent-memories.js";
import { normalizeWorkspaceKey } from "./workspace.js";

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
  sessionId?: string;
  runId?: string;
  importance?: number;
}

export interface RecallMemoryInput {
  workspaceKey: string;
  query?: string;
  limit?: number;
  trackUsage?: boolean;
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

export class AgentMemoryService {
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
    const key = cleanText(input.key, MEMORY_LIMITS.maxKeyChars) || newId("mem");
    const importance = clamp(input.importance ?? 5, 0, 10);

    const record = await this.repo.save({
      workspaceKey,
      key,
      title,
      content,
      source: cleanText(input.source, 80) || "agent",
      sessionId: input.sessionId ?? null,
      runId: input.runId ?? null,
      importance,
    });
    await this.repo.prune(workspaceKey, MEMORY_LIMITS.maxMemoriesPerWorkspace);
    return record;
  }

  async create(input: SaveMemoryInput): Promise<AgentMemoryRecord> {
    const workspaceKey = this.resolveWorkspaceKey(input.workspaceKey);
    const key = cleanText(input.key, MEMORY_LIMITS.maxKeyChars);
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

  async remove(input: DeleteMemoryInput): Promise<boolean> {
    const workspaceKey = this.resolveWorkspaceKey(input.workspaceKey);
    if (input.id?.trim()) {
      return this.repo.deleteById(workspaceKey, input.id.trim());
    }
    if (input.key?.trim()) {
      return this.repo.deleteByKey(workspaceKey, input.key.trim());
    }
    return false;
  }
}
