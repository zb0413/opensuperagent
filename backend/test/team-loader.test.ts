import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { collectTeamWorkerIds, loadTeams, parseTeamFile } from "../src/team/index.js";

const VALID_TEAM = `id: ssf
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
      id: "ssf",
      description: "Spec flow team",
      triage: "triage",
      workers: ["triage", "build-executor"],
    });
    const teams = loadTeams(root);
    assert.equal(teams.length, 1);
    assert.equal(teams[0]!.id, "ssf");
    assert.equal(teams[0]!.root, pack);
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
      { id: "a", description: "A", triage: "triage", workers: ["triage", "coding"] },
      { id: "b", description: "B", triage: "triage", workers: ["triage", "qa"] },
    ];
    assert.deepEqual(collectTeamWorkerIds(teams), ["triage", "coding", "qa"]);
  });
});
