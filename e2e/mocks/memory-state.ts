import type {
  MemoryInput,
  MemoryView,
  MemoryWorkspaceView,
} from "../../frontend/src/api";

const WORKSPACE_A = "/workspace/e2e";
const WORKSPACE_B = "/workspace/second";
const CREATED_AT = "2026-01-01T10:00:00.000Z";
const UPDATED_AT = "2026-01-02T10:00:00.000Z";

const SEED_MEMORIES: MemoryView[] = [
  {
    id: "memory-e2e-0001",
    workspaceKey: WORKSPACE_A,
    key: "deploy-target",
    title: "Deploy target",
    content: "Staging deploys use the eu-west cluster",
    source: "agent",
    sessionId: null,
    runId: null,
    importance: 8,
    useCount: 3,
    lastUsedAt: "2026-01-02T09:30:00.000Z",
    createdAt: CREATED_AT,
    updatedAt: UPDATED_AT,
  },
  {
    id: "memory-e2e-0002",
    workspaceKey: WORKSPACE_B,
    key: "review-style",
    title: "Review style",
    content: "Prefer small pull requests with a focused summary",
    source: "console",
    sessionId: null,
    runId: null,
    importance: 4,
    useCount: 1,
    lastUsedAt: null,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
  },
];

function copy(memory: MemoryView): MemoryView {
  return JSON.parse(JSON.stringify(memory)) as MemoryView;
}

export class MemoryState {
  private memories: MemoryView[] = SEED_MEMORIES.map(copy);
  private sequence = 2;

  workspaces(): MemoryWorkspaceView[] {
    const counts = new Map<string, number>();
    for (const memory of this.memories) {
      counts.set(memory.workspaceKey, (counts.get(memory.workspaceKey) ?? 0) + 1);
    }
    return Array.from(counts, ([workspaceKey, count]) => ({
      workspaceKey,
      count,
    })).sort(
      (a, b) => b.count - a.count || a.workspaceKey.localeCompare(b.workspaceKey),
    );
  }

  list(workspaceKey?: string | null): MemoryView[] {
    return this.memories
      .filter((memory) => !workspaceKey || memory.workspaceKey === workspaceKey)
      .sort(
        (a, b) =>
          b.importance - a.importance ||
          b.updatedAt.localeCompare(a.updatedAt),
      )
      .map(copy);
  }

  create(input: MemoryInput): MemoryView {
    const now = new Date().toISOString();
    const record: MemoryView = {
      id: `memory-e2e-${String(++this.sequence).padStart(4, "0")}`,
      workspaceKey: input.workspaceKey || WORKSPACE_A,
      key: String(input.key ?? ""),
      title: String(input.title ?? "") || String(input.content ?? "").slice(0, 200),
      content: String(input.content ?? ""),
      source: "console",
      sessionId: null,
      runId: null,
      importance: Number(input.importance ?? 5),
      useCount: 0,
      lastUsedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.memories.unshift(record);
    return copy(record);
  }

  update(id: string, input: MemoryInput, workspaceKey?: string | null): MemoryView | null {
    const index = this.memories.findIndex(
      (memory) =>
        memory.id === id && (!workspaceKey || memory.workspaceKey === workspaceKey),
    );
    if (index < 0) return null;
    const current = this.memories[index]!;
    this.memories[index] = {
      ...current,
      key: String(input.key ?? current.key),
      title: String(input.title ?? current.title),
      content: String(input.content ?? current.content),
      importance: Number(input.importance ?? current.importance),
      updatedAt: new Date().toISOString(),
    };
    return copy(this.memories[index]!);
  }

  remove(id: string, workspaceKey?: string | null): boolean {
    const before = this.memories.length;
    this.memories = this.memories.filter(
      (memory) =>
        memory.id !== id ||
        (!!workspaceKey && memory.workspaceKey !== workspaceKey),
    );
    return this.memories.length < before;
  }
}
