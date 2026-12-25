import { existsSync, readFileSync } from "node:fs";
import type { Store } from "../storage/index.js";
import type { Task, Trigger } from "../types.js";
import type { DataPaths } from "../paths.js";
import { readTriggerPayload } from "../ingress/text.js";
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
const HANDOFF_PAYLOAD_HEADING = /^#\s+Handoff payload\b/im;

/** Remove the inlined handoff payload (referenced documents and answers) from an objective. */
export function stripHandoffPayload(text: string): string {
  const match = HANDOFF_PAYLOAD_HEADING.exec(text);
  return match ? text.slice(0, match.index).trimEnd() : text;
}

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
  const byId = new Map<string, DevelopmentTaskItem>();
  const upsert = (id: string, title: string, done: boolean) => {
    const existing = byId.get(id);
    if (existing) {
      existing.done = existing.done || done;
      if (!existing.title && title) existing.title = title;
      return;
    }
    const item: DevelopmentTaskItem = { id, title, done };
    byId.set(id, item);
    items.push(item);
  };
  for (const line of content.split(/\r?\n/)) {
    const heading = TASK_HEADING.exec(line);
    if (heading) {
      upsert(heading[1]!.toUpperCase(), heading[2]?.trim() ?? "", false);
      continue;
    }
    const checkbox = CHECKBOX.exec(line);
    if (!checkbox) continue;
    const raw = checkbox[2]!.trim();
    const explicit = CHECKBOX_ID.exec(raw);
    const id = explicit ? explicit[1]!.toUpperCase() : raw;
    if (!id) continue;
    upsert(
      id,
      explicit ? raw.slice(explicit[0].length).trim() : raw,
      checkbox[1]!.toLowerCase() === "x",
    );
  }
  return items;
}

function hasChecklistArtifact(task: Task): boolean {
  return (task.result?.artifacts ?? []).some((path) =>
    CHECKLIST_ARTIFACT.test(path),
  );
}

interface ChecklistSource {
  content: string;
  ownerTaskId: string;
}

/**
 * Resolve the single task that authored the checklist. Only that task is
 * excluded from dispatched-item accounting; workers that update the same
 * shared checklist and report it in `result.artifacts` must still count.
 */
function readChecklist(tasks: Task[]): ChecklistSource | null {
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
      return { content: readFileSync(absolute, "utf8"), ownerTaskId: task.id };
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

async function readDispatchedItemIds(
  store: Store,
  task: Task,
  paths: DataPaths | undefined,
  payloadCache: Map<string, Record<string, unknown> | null>,
): Promise<string[] | null> {
  if (!paths || !task.handoffTriggerId) return null;
  let payload = payloadCache.get(task.handoffTriggerId);
  if (payload === undefined) {
    const trigger: Trigger | null = await store.triggers.get(task.handoffTriggerId);
    payload = trigger ? readTriggerPayload(paths, trigger) : null;
    payloadCache.set(task.handoffTriggerId, payload);
  }
  const handoff = payload?.handoff;
  if (!handoff || typeof handoff !== "object" || Array.isArray(handoff))
    return null;
  const raw = (handoff as Record<string, unknown>).taskItemIds;
  return Array.isArray(raw)
    ? raw.filter((id): id is string => typeof id === "string")
    : null;
}

/**
 * Compare the trace's development checklist against the worker tasks that were
 * dispatched for it. A checklist item counts as settled only when a terminal
 * downstream worker task was dispatched for it (structured `taskItemIds` in the
 * handoff trigger payload, or a stripped objective/summary mention for legacy
 * traces). Checkbox `[x]` marks are documentation state only and cannot bypass
 * the system gate.
 */
export async function analyzeTraceCompletion(
  store: Store,
  traceId: string,
  triageIds: ReadonlySet<string>,
  paths?: DataPaths,
): Promise<DevelopmentTaskAnalysis> {
  const tasks = await store.tasks.listByTraceId(traceId);
  const checklist = readChecklist(tasks);
  if (!checklist) return emptyAnalysis();

  const items = parseDevelopmentTasks(checklist.content);
  if (!items.length) return emptyAnalysis();

  const checklistIds = items.map((item) => item.id);
  const byUpperId = new Map(checklistIds.map((id) => [id.toUpperCase(), id]));
  const checklistOwners = new Set([checklist.ownerTaskId]);
  const dispatched = new Set<string>();
  const payloadCache = new Map<string, Record<string, unknown> | null>();

  for (const task of tasks) {
    if (triageIds.has(task.definition.id)) continue;
    if (checklistOwners.has(task.id)) continue;
    if (task.status === "cancelled") continue;
    if (!store.tasks.isTerminal(task.status)) continue;
    const structured = await readDispatchedItemIds(
      store,
      task,
      paths,
      payloadCache,
    );
    if (structured !== null) {
      for (const raw of structured) {
        const canonical = byUpperId.get(raw.trim().toUpperCase());
        if (canonical) dispatched.add(canonical);
      }
      continue;
    }
    const text = `${stripHandoffPayload(task.objective)}\n${task.result?.summary ?? ""}`;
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
