import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { expandEnvReferences } from "../env.js";
import type { RemoteSkillSpec, TeamSpec } from "../types.js";

const TEAM_FILE_NAMES = ["team.yml", "team.yaml", "config.yml", "config.yaml"] as const;

function textField(value: unknown, label: string, file: string): string {
  if (typeof value !== "string" || !value.trim())
    throw new Error(`${file}: ${label} must be a non-empty string`);
  return value.trim();
}

function activeField(value: unknown, file: string): boolean {
  if (value === undefined) return false;
  if (typeof value !== "boolean")
    throw new Error(`${file}: active must be a boolean`);
  return value;
}

function parseRemoteSkills(value: unknown, file: string): RemoteSkillSpec[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value))
    throw new Error(`${file}: remoteSkills must be a list`);
  return value.map((entry, index) => {
    const label = `remoteSkills[${index}]`;
    if (!entry || typeof entry !== "object" || Array.isArray(entry))
      throw new Error(`${file}: ${label} must be a mapping`);
    const raw = entry as Record<string, unknown>;
    const source = textField(raw.source, `${label}.source`, file);
    if (!Array.isArray(raw.skills) || raw.skills.length === 0)
      throw new Error(`${file}: ${label}.skills must be a non-empty list`);
    const skills = raw.skills.map((skill, skillIndex) =>
      textField(skill, `${label}.skills[${skillIndex}]`, file),
    );
    if (new Set(skills).size !== skills.length)
      throw new Error(`${file}: ${label}.skills contains duplicates`);
    const agent =
      raw.agent === undefined ? "codex" : textField(raw.agent, `${label}.agent`, file);
    return { source, skills, agent };
  });
}

export function parseTeamFile(filePath: string): TeamSpec {
  const raw = parseYaml(readFileSync(filePath, "utf8"));
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new Error(`${filePath}: team config must contain a mapping`);
  const spec = expandEnvReferences(raw, filePath) as Record<string, unknown>;
  const active = activeField(spec.active, filePath);
  const id = textField(spec.id, "id", filePath);
  const description = textField(spec.description, "description", filePath);
  const rawRoutingPrompt = spec.routingPrompt;
  const routingPrompt =
    rawRoutingPrompt === undefined ||
    rawRoutingPrompt === null ||
    (typeof rawRoutingPrompt === "string" && !rawRoutingPrompt.trim())
      ? description
      : textField(rawRoutingPrompt, "routingPrompt", filePath);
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
  const remoteSkills = parseRemoteSkills(spec.remoteSkills, filePath);
  const team: TeamSpec = { id, description, routingPrompt, triage, workers, active };
  return remoteSkills ? { ...team, remoteSkills } : team;
}

/**
 * Scan <teamsRoot>/* and load every pack that has a team config file and is
 * marked active. Packs without a team config file (e.g. a bare definitions
 * directory) and packs with `active: false` are ignored so existing
 * installations keep starting.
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
    if (!team.active) continue;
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
