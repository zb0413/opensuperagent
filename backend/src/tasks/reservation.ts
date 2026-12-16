import type { Task, WorkerDefinitionSpec } from "../types.js";

/** workspacePath value used by a Task before the Router adopts it. */
export const RESERVATION_WORKSPACE_PATH = "pending";

/** Placeholder worker id carried by a Task before the Router adopts it. */
export const RESERVATION_DEFINITION_ID = "pending";

/** Minimal definition carried by a Task reserved before Router classification. */
export function placeholderDefinition(): WorkerDefinitionSpec {
  return {
    id: RESERVATION_DEFINITION_ID,
    description: "Awaiting worker classification",
    systemPrompt: "",
    model: "",
    tools: [],
    skills: [],
  };
}

/** Whether a Task is still an uninitialized goal-ingress reservation. */
export function isReservation(task: Task): boolean {
  return (
    task.workspacePath === RESERVATION_WORKSPACE_PATH &&
    task.definition.id === RESERVATION_DEFINITION_ID
  );
}
