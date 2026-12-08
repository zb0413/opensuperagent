import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { expandEnvReferences } from "../env.js";
import type { TeamSpec } from "../types.js";

const TEAM_FILE_NAMES = ["team.yml", "team.yaml"] as const;

function textField(value: unknown, label: string, file: string): string {
  if (typeof value !== "string" || !value.trim())
    throw new Error(`${file}: ${label} must be a non-empty string`);
  return value.trim();
}

export function parseTeamFile(filePath: string): TeamSpec {
  const raw = parseYaml(readFileSync(filePath, "utf8"));
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new Error(`${filePath}: team.yml must contain a mapping`);
  const spec = expandEnvReferences(raw, filePath) as Record<string, unknown>;
  const id = textField(spec.id, "id", filePath);
  const description = textField(spec.description, "description", filePath);
  const triage = textField(spec.triage, "triage", filePath);
  if (!Array.isArray(spec.workers) || spec.workers.length === 0)
    throw new Error(`${filePath}: workers must be a non-empty list`);
  const workers = spec.workers.map((value, index) =>
    textField(value, `workers[${index}]`, filePath),
  );
  if (new Set(workers).size !== workers.length)
    throw new Error(`${filePath}: workers contains duplicate ids`);
  if (!workers.includes(triage))
    throw new Error(`${filePath}: triage "${triage}" must also be listed in workers`);
  return { id, description, triage, workers };
}

/**
 * Scan <teamsRoot>/* and load every pack that has a team.yml. Packs without
 * one (e.g. the legacy `seed` pack) are ignored so existing installations
 * keep starting.
 */
export function loadTeams(teamsRoot: string): TeamSpec[] {
  if (!existsSync(teamsRoot)) return [];
  const teams: TeamSpec[] = [];
  const seen = new Set<string>();
  for (const name of readdirSync(teamsRoot).sort()) {
    const dir = join(teamsRoot, name);
    if (!statSync(dir).isDirectory()) continue;
    const file = TEAM_FILE_NAMES.map((candidate) => join(dir, candidate)).find(
      existsSync,
    );
    if (!file) continue;
    const team = parseTeamFile(file);
    if (seen.has(team.id))
      throw new Error(`Duplicate team id "${team.id}" in ${teamsRoot}`);
    seen.add(team.id);
    teams.push({ ...team, root: dir });
  }
  return teams;
}

/** Every worker id enabled by at least one team. */
export function collectTeamWorkerIds(teams: readonly TeamSpec[]): string[] {
  const ids = new Set<string>();
  for (const team of teams) {
    for (const id of team.workers) ids.add(id);
    if (team.triage) ids.add(team.triage);
  }
  return [...ids];
}
