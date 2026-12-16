import type { TeamView, WorkerDefinition } from "../api";

export interface HandoffTarget {
  teamId: string;
  /** Handoffs still carry a worker id; the team's triage is its entry point. */
  definitionId: string;
  description: string;
}

/**
 * Only active teams are offered. Internal workers are intentionally hidden:
 * the selected team's triage worker performs the second-level assignment.
 */
export function buildHandoffTargets(
  teams: TeamView[],
  definitions: WorkerDefinition[],
): HandoffTarget[] {
  const enabled = new Set(definitions.map((definition) => definition.id));
  return teams
    .filter((team) => enabled.has(team.triage))
    .map((team) => ({
      teamId: team.id,
      definitionId: team.triage,
      description: team.description,
    }));
}
