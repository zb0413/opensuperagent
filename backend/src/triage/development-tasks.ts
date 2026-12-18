import { existsSync, readFileSync } from "node:fs";
import type { Store } from "../storage/index.js";
import type { Task } from "../types.js";
import { resolveArtifactPath } from "../api/workspace-view.js";

/** One actionable item parsed from docs/development-tasks.md. */
export interface DevelopmentTaskItem {
  id: string;
  title: string;
  done: boolean;
}

/** Completion analysis for a whole handoff trace. */
export interface DevelopmentTaskAnalysis {
  hasChecklist: boolean;
  total: number;
  completed: number;
  pendingIds: string[];
  checklistIds: string[];
  dispatchedIds: string[];
}

const CHECKLIST_ARTIFACT = /development-tasks\.md$/i;
const TASK_HEADING = /^\s*#{2,5}\s+(T-\d+)\b[：:\s、.-]*(.*)$/i;
const CHECKBOX = /^\s*[-*+]\s+\[([ xX])\]\s+(.+)$/;
const CHECKBOX_ID = /^(T-\d+)\b/i;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** True when a task id is mentioned in a worker objective/summary. */
export function idMatchesText(id: string, text: string): boolean {
  if (/^T-\d+$/i.test(id))
    return new RegExp(`\\b${escapeRegExp(id)}\\b`, "i").test(text);
  return new RegExp(
    `(^|[^a-z0-9])${escapeRegExp(id)}($|[^a-z0-9])`,
    "i",
  ).test(text);
}

/**
 * Parse task items from a development task list. Supports both the real
 * plan-worker format (`### T-01 ...`) and checkbox lists (`- [ ] item 1`).
 */
export function parseDevelopmentTasks(content: string): DevelopmentTaskItem[] {
  const items: DevelopmentTaskItem[] = [];
  const seen = new Set<string>();
  for (const line of content.split(/\r?\n/)) {
    const heading = TASK_HEADING.exec(line);
    if (heading) {
      const id = heading[1]!.toUpperCase();
      if (!seen.has(id)) {
        seen.add(id);
        items.push({ id, title: heading[2]?.trim() ?? "", done: false });
      }
      continue;
    }
    const checkbox = CHECKBOX.exec(line);
    if (!checkbox) continue;
    const raw = checkbox[2]!.trim();
    const explicit = CHECKBOX_ID.exec(raw);
    const id = explicit ? explicit[1]!.toUpperCase() : raw;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    items.push({
      id,
      title: explicit ? raw.slice(explicit[0].length).trim() : raw,
      done: checkbox[1]!.toLowerCase() === "x",
    });
  }
  return items;
}

function hasChecklistArtifact(task: Task): boolean {
  return (task.result?.artifacts ?? []).some((path) =>
    CHECKLIST_ARTIFACT.test(path),
  );
}

function readChecklist(tasks: Task[]): string | null {
  const withChecklist = tasks.filter(hasChecklistArtifact);
  if (!withChecklist.length) return null;
  const ordered = [
    ...withChecklist.filter((task) => task.definition.id === "plan"),
    ...withChecklist.filter((task) => task.definition.id !== "plan"),
  ];
  for (const task of ordered) {
    const candidate = (task.result?.artifacts ?? []).find((path) =>
      CHECKLIST_ARTIFACT.test(path),
    );
    if (!candidate) continue;
    const absolute = resolveArtifactPath(task, candidate);
    if (!absolute || !existsSync(absolute)) continue;
    try {
      return readFileSync(absolute, "utf8");
    } catch {
      // Unreadable artifact degrades to "no checklist" rather than blocking.
    }
  }
  return null;
}

function emptyAnalysis(): DevelopmentTaskAnalysis {
  return {
    hasChecklist: false,
    total: 0,
    completed: 0,
    pendingIds: [],
    checklistIds: [],
    dispatchedIds: [],
  };
}

/**
 * Compare the trace's development checklist against the worker tasks that were
 * dispatched for it. A checklist item counts as settled only when a downstream
 * worker task mentioning that item reached a terminal state, or the checklist
 * itself marks the item done.
 */
export async function analyzeTraceCompletion(
  store: Store,
  traceId: string,
  triageIds: ReadonlySet<string>,
): Promise<DevelopmentTaskAnalysis> {
  const tasks = await store.tasks.listByTraceId(traceId);
  const content = readChecklist(tasks);
  if (!content) return emptyAnalysis();

  const items = parseDevelopmentTasks(content);
  if (!items.length) return emptyAnalysis();

  const checklistIds = items.map((item) => item.id);
  const checklistOwners = new Set(
    tasks.filter(hasChecklistArtifact).map((task) => task.id),
  );
  const dispatched = new Set<string>();
  for (const item of items) if (item.done) dispatched.add(item.id);

  for (const task of tasks) {
    if (triageIds.has(task.definition.id)) continue;
    if (checklistOwners.has(task.id)) continue;
    if (task.status === "cancelled") continue;
    if (!store.tasks.isTerminal(task.status)) continue;
    const text = `${task.objective}\n${task.result?.summary ?? ""}`;
    for (const id of checklistIds) {
      if (idMatchesText(id, text)) dispatched.add(id);
    }
  }

  return {
    hasChecklist: true,
    total: items.length,
    completed: dispatched.size,
    pendingIds: checklistIds.filter((id) => !dispatched.has(id)),
    checklistIds,
    dispatchedIds: [...dispatched],
  };
}
