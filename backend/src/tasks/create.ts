import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { snapshotSkillsForTask } from "../catalog/index.js";
import type { GoalWorkspaceService } from "../execution/goal-workspace.js";
import type { WorkspaceManager } from "../execution/workspace.js";
import type { DataPaths } from "../paths.js";
import type { Store } from "../storage/index.js";
import type { Task, WorkerDefinitionSpec } from "../types.js";
import {
  copyWorkspaceArtifacts,
  renderArtifactManifest,
  scanWorkspaceArtifacts,
} from "./artifacts.js";
import {
  RESERVATION_WORKSPACE_PATH,
  placeholderDefinition,
} from "./reservation.js";

export { isReservation, placeholderDefinition } from "./reservation.js";

export interface CreateTaskForTriggerInput {
  store: Store;
  paths: DataPaths;
  workspaces: WorkspaceManager;
  /** Optional service that keeps the goal workspace under git. */
  goalWorkspaces?: GoalWorkspaceService;
  ownerId: string;
  objective: string;
  definition: WorkerDefinitionSpec;
  originTriggerId: string;
  sourceTaskId?: string | null;
  parentTaskId?: string | null;
  traceId?: string;
  handoffTriggerId?: string | null;
  /** Source document to materialize in the child workspace for large handoffs. */
  handoffArtifactPath?: string | null;
  /** User supplied working directory for the goal; empty means the default one. */
  workingDir?: string | null;
  /** Task whose completed work products must be copied into this workspace. */
  copyArtifactsFrom?: string | null;
  /** Adopt a Task reserved at goal-ingress time instead of inserting a new one. */
  adoptTaskId?: string;
}

/** Persist a lightweight pending Task synchronously when a console goal is accepted. */
export async function reserveTaskForTrigger(input: {
  store: Store;
  triggerId: string;
  text: string;
  ownerId?: string;
}): Promise<Task> {
  return input.store.tasks.insert({
    ownerId: input.ownerId ?? "owner",
    objective: input.text,
    definition: placeholderDefinition(),
    originTriggerId: input.triggerId,
    workspacePath: RESERVATION_WORKSPACE_PATH,
    status: "pending",
  });
}

/** Create a fully initialized pending Task, shared by the Router and the console goal path. */
export async function createTaskForTrigger(
  input: CreateTaskForTriggerInput,
): Promise<Task> {
  const {
    store,
    paths,
    workspaces,
    goalWorkspaces,
    ownerId,
    objective,
    definition,
    originTriggerId,
    sourceTaskId,
    parentTaskId,
    traceId,
    handoffTriggerId,
    handoffArtifactPath,
    workingDir,
    copyArtifactsFrom,
    adoptTaskId,
  } = input;
  const sourceTask = copyArtifactsFrom
    ? await store.tasks.get(copyArtifactsFrom)
    : null;
  let artifactManifest = "";
  if (sourceTask) {
    const scan = scanWorkspaceArtifacts(
      sourceTask.workspacePath,
      sourceTask.result?.artifacts ?? [],
    );
    artifactManifest = renderArtifactManifest(scan.paths, scan.truncated);
  }
  const effectiveObjective = artifactManifest
    ? `${objective}\n\n${artifactManifest}`
    : objective;
  let task: Task;
  if (adoptTaskId) {
    const reserved = await store.tasks.get(adoptTaskId);
    if (!reserved) throw new Error(`Reserved task ${adoptTaskId} not found`);
    const adopted = await store.tasks.adoptReservation(reserved.id, {
      definition,
      objective: effectiveObjective,
      sourceTaskId,
      parentTaskId,
      traceId,
      handoffTriggerId,
    });
    if (!adopted)
      throw new Error(`Reserved task ${reserved.id} can no longer be adopted`);
    task = (await store.tasks.get(reserved.id))!;
  } else {
    task = await store.tasks.insert({
      ownerId,
      objective: effectiveObjective,
      definition,
      originTriggerId,
      workspacePath: RESERVATION_WORKSPACE_PATH,
      status: "pending",
      sourceTaskId,
      parentTaskId,
      traceId,
      handoffTriggerId,
    });
  }

  const workspacePath = workspaces.ensureTaskWorkspace(task.id);
  let effectiveWorkspace = workspacePath;
  let branch: string | null = null;
  if (goalWorkspaces) {
    const prepared = await goalWorkspaces.prepare({
      taskId: task.id,
      traceId: task.traceId,
      workspacePath,
      workingDir: workingDir ?? null,
      parentTaskId: parentTaskId ?? null,
      sourceTaskId: sourceTaskId ?? null,
    });
    effectiveWorkspace = prepared.workspacePath;
    branch = prepared.branch;
  }
  if (handoffArtifactPath && existsSync(handoffArtifactPath)) {
    const copied = join(effectiveWorkspace, "docs", "handoff-requirements.md");
    mkdirSync(dirname(copied), { recursive: true });
    copyFileSync(handoffArtifactPath, copied);
  }
  if (sourceTask) copyWorkspaceArtifacts(sourceTask, effectiveWorkspace);
  mkdirSync(paths.taskSkills(task.id), { recursive: true });
  await snapshotSkillsForTask(store, definition.skills, paths.taskSkills(task.id));
  await store.tasks.updateWorkspacePath(task.id, effectiveWorkspace, branch);

  const eventsPath = paths.sessionEvents(task.id, "main");
  mkdirSync(dirname(eventsPath), { recursive: true });
  await store.sessions.ensure(task.id, eventsPath);

  return (await store.tasks.get(task.id))!;
}
