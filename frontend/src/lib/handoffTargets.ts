import type { TeamView, WorkerDefinition } from "../api";

export interface HandoffTarget {
  key: string;
  definitionId: string;
  teamId: string | null;
  description: string;
  isTriage: boolean;
}

export interface HandoffTargetGroup {
  id: string;
  label: string;
  description: string;
  targets: HandoffTarget[];
}

export function buildHandoffTargets(
  teams: TeamView[],
  definitions: WorkerDefinition[],
): HandoffTargetGroup[] {
  const definitionsById = new Map(
    definitions.map((definition) => [definition.id, definition]),
  );
  const used = new Set<string>();
  const groups: HandoffTargetGroup[] = [];

  for (const team of teams) {
    const targets: HandoffTarget[] = [];
    const add = (id: string, isTriage: boolean) => {
      const definition = definitionsById.get(id);
      if (!definition || used.has(definition.id)) return;
      used.add(definition.id);
      targets.push({
        key: `${team.id}:${definition.id}`,
        definitionId: definition.id,
        teamId: team.id,
        description: definition.description,
        isTriage,
      });
    };

    add(team.triage, true);
    for (const id of team.workers) add(id, id === team.triage);
    if (targets.length) {
      groups.push({
        id: team.id,
        label: team.id,
        description: team.description,
        targets,
      });
    }
  }

  const others = definitions
    .filter((definition) => !used.has(definition.id))
    .map((definition) => ({
      key: `other:${definition.id}`,
      definitionId: definition.id,
      teamId: null,
      description: definition.description,
      isTriage: false,
    }));
  if (others.length) {
    groups.push({
      id: "other",
      label: "waiting.handoffOtherWorkers",
      description: "waiting.handoffOtherHint",
      targets: others,
    });
  }

  return groups;
}
