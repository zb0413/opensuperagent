import type { WorkerDefinitionSpec } from "../types.js";

/** Predicate that reports whether a worker definition id is enabled. */
export type WorkerPredicate = (id: string) => boolean;

/** Build an O(1) lookup predicate from the configured `works` list. */
export function createWorkerAllowlist(works: readonly string[]): WorkerPredicate {
  const allowed = new Set(works);
  return (id) => allowed.has(id);
}

/** Keep only definitions whose id passes the predicate. */
export function filterEnabledDefinitions(
  predicate: WorkerPredicate,
  definitions: readonly WorkerDefinitionSpec[],
): WorkerDefinitionSpec[] {
  return definitions.filter((definition) => predicate(definition.id));
}
