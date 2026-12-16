import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { collectTeamWorkerIds, loadTeams, parseTeamFile } from "../src/team/index.js";

const VALID_TEAM = `active: true
id: ssf
description: "Spec flow team"
triage: triage
workers:
  - triage
  - build-executor
`;

function tempRoot(): string {
  return mkdtempSync(join(tmpdir(), "osa-team-loader-"));
}

describe("team loader", () => {
  const roots: string[] = [];
  after(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });

  it("parses a valid team.yml and fills the pack root", () => {
    const root = tempRoot();
    roots.push(root);
    const pack = join(root, "ssf");
    mkdirSync(pack);
    const file = join(pack, "team.yml");
    writeFileSync(file, VALID_TEAM, "utf8");
    assert.deepEqual(parseTeamFile(file), {
      active: true,
      id: "ssf",
      description: "Spec flow team",
      routingPrompt: "Spec flow team",
      triage: "triage",
      workers: ["triage", "build-executor"],
    });
    const teams = loadTeams(root);
    assert.equal(teams.length, 1);
    assert.equal(teams[0]!.id, "ssf");
    assert.equal(teams[0]!.root, pack);
  });

  it("parses an explicit routingPrompt and falls back when it is blank", () => {
    const root = tempRoot();
    roots.push(root);
    const explicit = join(root, "explicit.yml");
    writeFileSync(
      explicit,
      VALID_TEAM.replace(
        'description: "Spec flow team"',
        'description: "Spec flow team"\nroutingPrompt: "Only confirmed requirements"',
      ),
      "utf8",
    );
    const parsed = parseTeamFile(explicit);
    assert.equal(parsed.description, "Spec flow team");
    assert.equal(parsed.routingPrompt, "Only confirmed requirements");

    const blank = join(root, "blank.yml");
    writeFileSync(
      blank,
      VALID_TEAM.replace(
        'description: "Spec flow team"',
        'description: "Spec flow team"\nroutingPrompt: "   "',
      ),
      "utf8",
    );
    assert.equal(parseTeamFile(blank).routingPrompt, "Spec flow team");
  });

  it("rejects a non-string routingPrompt", () => {
    const root = tempRoot();
    roots.push(root);
    const file = join(root, "team.yml");
    writeFileSync(
      file,
      VALID_TEAM.replace(
        'description: "Spec flow team"',
        'description: "Spec flow team"\nroutingPrompt: 42',
      ),
      "utf8",
    );
    assert.throws(() => parseTeamFile(file), /routingPrompt must be a non-empty string/);
  });

  it("rejects a missing required field", () => {
    const root = tempRoot();
    roots.push(root);
    const file = join(root, "team.yml");
    writeFileSync(file, "description: Team\ntriage: triage\nworkers: [triage]\n", "utf8");
    assert.throws(() => parseTeamFile(file), /must be a non-empty string/);
  });

  it("requires triage to be listed in workers", () => {
    const root = tempRoot();
    roots.push(root);
    const file = join(root, "team.yml");
    writeFileSync(
      file,
      "id: ssf\ndescription: Team\ntriage: triage\nworkers: [build-executor]\n",
      "utf8",
    );
    assert.throws(() => parseTeamFile(file), /must also be listed in workers/);
  });

  it("skips packs whose active flag is not true", () => {
    const root = tempRoot();
    roots.push(root);
    const active = join(root, "on");
    const inactive = join(root, "off");
    const missing = join(root, "missing");
    mkdirSync(active);
    mkdirSync(inactive);
    mkdirSync(missing);
    writeFileSync(join(active, "team.yml"), VALID_TEAM, "utf8");
    writeFileSync(join(inactive, "team.yml"), VALID_TEAM.replace("active: true", "active: false"), "utf8");
    writeFileSync(join(missing, "config.yml"), VALID_TEAM.replace("active: true\n", ""), "utf8");
    const teams = loadTeams(root);
    assert.equal(teams.length, 1);
    assert.equal(teams[0]!.id, "ssf");
    assert.equal(teams[0]!.root, active);
  });

  it("rejects a non-boolean active flag", () => {
    const root = tempRoot();
    roots.push(root);
    const file = join(root, "team.yml");
    writeFileSync(file, VALID_TEAM.replace("active: true", 'active: "yes"'), "utf8");
    assert.throws(() => parseTeamFile(file), /active must be a boolean/);
  });

  it("parses remoteSkills from a team config.yml", () => {
    const root = tempRoot();
    roots.push(root);
    const pack = join(root, "remote");
    mkdirSync(pack);
    const file = join(pack, "config.yml");
    writeFileSync(
      file,
      `${VALID_TEAM}remoteSkills:
  - source: mattpocock/skills
    skills:
      - grill-with-docs
      - grilling
`,
      "utf8",
    );
    const expected = [
      {
        source: "mattpocock/skills",
        skills: ["grill-with-docs", "grilling"],
        agent: "codex",
      },
    ];
    assert.deepEqual(parseTeamFile(file).remoteSkills, expected);
    const teams = loadTeams(root);
    assert.equal(teams.length, 1);
    assert.deepEqual(teams[0]!.remoteSkills, expected);
    assert.equal(teams[0]!.root, pack);
  });

  it("rejects invalid remoteSkills entries", () => {
    const root = tempRoot();
    roots.push(root);
    const file = join(root, "team.yml");
    writeFileSync(
      file,
      `${VALID_TEAM}remoteSkills:
  - source: mattpocock/skills
    skills: []
`,
      "utf8",
    );
    assert.throws(() => parseTeamFile(file), /remoteSkills\[0\]\.skills must be a non-empty list/);
  });

  it("skips packs without team.yml and reports duplicate ids", () => {
    const root = tempRoot();
    roots.push(root);
    mkdirSync(join(root, "legacy"));
    const first = join(root, "a");
    const second = join(root, "b");
    mkdirSync(first);
    mkdirSync(second);
    writeFileSync(join(first, "team.yml"), VALID_TEAM, "utf8");
    writeFileSync(join(second, "team.yml"), VALID_TEAM, "utf8");
    assert.throws(() => loadTeams(root), /Duplicate team id/);
  });

  it("unions worker ids across teams", () => {
    const teams = [
      { id: "a", description: "A", triage: "triage", workers: ["triage", "plan"] },
      { id: "b", description: "B", triage: "triage", workers: ["triage", "qa"] },
    ];
    assert.deepEqual(collectTeamWorkerIds(teams), ["triage", "plan", "qa"]);
  });
});
