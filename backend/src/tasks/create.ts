import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { snapshotSkillsForTask } from "../catalog/index.js";
import type { WorkspaceManager } from "../execution/workspace.js";
import type { DataPaths } from "../paths.js";
import type { Store } from "../storage/index.js";
import type { Task, WorkerDefinitionSpec } from "../types.js";

export interface CreateTaskForTriggerInput {
  store: Store;
  paths: DataPaths;
  workspaces: WorkspaceManager;
  ownerId: string;
  objective: string;
  definition: WorkerDefinitionSpec;
  originTriggerId: string;
}

/** Create a fully initialized pending Task, shared by the Router and the console goal path. */
export async function createTaskForTrigger(
  input: CreateTaskForTriggerInput,
): Promise<Task> {
  const { store, paths, workspaces, ownerId, objective, definition, originTriggerId } =
    input;
  const task = await store.tasks.insert({
    ownerId,
    objective,
    definition,
    originTriggerId,
    workspacePath: "pending",
    status: "pending",
  });

  const workspacePath = workspaces.ensureTaskWorkspace(task.id);
  mkdirSync(paths.taskSkills(task.id), { recursive: true });
  await snapshotSkillsForTask(store, definition.skills, paths.taskSkills(task.id));
  await store.tasks.updateWorkspacePath(task.id, workspacePath);

  const eventsPath = paths.sessionEvents(task.id, "main");
  mkdirSync(dirname(eventsPath), { recursive: true });
  await store.sessions.ensure(task.id, eventsPath);

  return (await store.tasks.get(task.id))!;
}
