import type { AgentType, WorkerDefinitionSpec } from "./types.js";

export const AGENT_TYPES = ["pizza", "pi"] as const;

export function isAgentType(value: unknown): value is AgentType {
  return value === "pizza" || value === "pi";
}

/** Validate an explicit agent_type value; absent values are allowed by resolution. */
export function parseAgentType(value: unknown, label: string): AgentType {
  if (!isAgentType(value))
    throw new Error(`${label}: agent_type must be one of ${AGENT_TYPES.join(", ")}`);
  return value;
}

/**
 * Worker definitions override the supervisor-wide default. Legacy definitions
 * without agent_type inherit the global value (ultimately "pizza").
 */
export function resolveAgentType(
  definition: Pick<WorkerDefinitionSpec, "agent_type"> | null | undefined,
  fallback: AgentType,
): AgentType {
  const value = definition?.agent_type;
  return value === undefined ? fallback : parseAgentType(value, "Worker definition");
}

/** Role-level override (router/watchdog) falls back to the global default. */
export function resolveRoleAgentType(
  value: AgentType | undefined,
  fallback: AgentType,
): AgentType {
  return value === undefined ? fallback : parseAgentType(value, "Agent role");
}

export function validateDefinitionAgentType(spec: WorkerDefinitionSpec): void {
  if (spec.agent_type !== undefined)
    parseAgentType(spec.agent_type, `Worker ${spec.id}`);
}
