import { api, type Task } from "../api";

/**
 * Poll the task list until a task created from the given ingress trigger shows
 * up. Continue/handoff endpoints return only a trigger id (no task id), so the
 * downstream task created by the Router must be located by originTriggerId.
 */
export async function waitForTask(triggerId: string): Promise<Task | null> {
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const { tasks } = await api.tasks();
    const created = tasks.find((task) => task.originTriggerId === triggerId);
    if (created) return created;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  return null;
}
