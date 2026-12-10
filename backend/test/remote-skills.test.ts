import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import {
  buildSkillsAddArgs,
  installTeamRemoteSkills,
  type SkillCommandRunner,
} from "../src/team/remote-skills.js";
import type { TeamSpec } from "../src/types.js";

const roots: string[] = [];

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "osa-remote-skills-"));
  roots.push(root);
  return root;
}

function teamWith(root: string, skills: string[]): TeamSpec {
  return {
    id: "remote",
    description: "Remote skills team",
    triage: "worker",
    workers: ["worker"],
    root,
    remoteSkills: [
      { source: "mattpocock/skills", skills, agent: "codex" },
    ],
  };
}

function skillMd(name: string): string {
  return `---\nname: ${name}\ndescription: ${name} skill\n---\n\nbody\n`;
}

function skillsFromArgs(args: string[]): string[] {
  const names: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--skill" && args[i + 1]) names.push(args[i + 1]!);
  }
  return names;
}

const fakeRunner: SkillCommandRunner = async ({ cwd, args }) => {
  const agentIndex = args.indexOf("--agent");
  const agent = agentIndex >= 0 ? args[agentIndex + 1]! : "codex";
  const skillsDir = join(cwd, agent, "skills");
  mkdirSync(skillsDir, { recursive: true });
  for (const name of skillsFromArgs(args)) {
    const dir = join(skillsDir, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), skillMd(name), "utf8");
  }
  return {};
};

const noopLogger = () => {};

describe("remote skill installer", () => {
  after(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });

  it("builds a non-interactive skills add command", () => {
    assert.deepEqual(
      buildSkillsAddArgs({ source: "mattpocock/skills", skills: ["a", "b"], agent: "codex" }),
      [
        "skills",
        "add",
        "mattpocock/skills",
        "--skill",
        "a",
        "--skill",
        "b",
        "--agent",
        "codex",
        "--copy",
        "--yes",
        "--quiet",
        "--no-config",
        "--no-gitignore",
      ],
    );
  });

  it("installs staged skills into the team skills directory", async () => {
    const root = tempRoot();
    const result = await installTeamRemoteSkills(teamWith(root, ["a", "b"]), {
      runner: fakeRunner,
      logger: noopLogger,
    });
    assert.equal(result.skipped, false);
    assert.deepEqual([...result.installed].sort(), ["a", "b"]);
    assert.ok(existsSync(join(root, "skills", "a", "SKILL.md")));
    assert.ok(existsSync(join(root, "skills", "b", "SKILL.md")));
    const lock = JSON.parse(
      readFileSync(join(root, ".remote-skills.lock.json"), "utf8"),
    ) as { entries: Record<string, { skills: string[] }> };
    const entry = Object.values(lock.entries)[0]!;
    assert.deepEqual([...entry.skills].sort(), ["a", "b"]);
    assert.equal(
      readdirSync(root).filter((name) => name.startsWith(".skills-install-")).length,
      0,
    );
  });

  it("skips installation when the offline override is set", async () => {
    const root = tempRoot();
    const key = "OPENSUPERAGENT_SKIP_REMOTE_SKILL_INSTALL";
    const previous = process.env[key];
    process.env[key] = "1";
    try {
      let calls = 0;
      const result = await installTeamRemoteSkills(teamWith(root, ["a"]), {
        runner: async (request) => {
          calls += 1;
          return fakeRunner(request);
        },
        logger: noopLogger,
      });
      assert.equal(calls, 0);
      assert.equal(result.skipped, true);
      assert.deepEqual(result.installed, []);
    } finally {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    }
  });

  it("skips installation when the lock still matches", async () => {
    const root = tempRoot();
    const team = teamWith(root, ["a"]);
    await installTeamRemoteSkills(team, { runner: fakeRunner, logger: noopLogger });
    let calls = 0;
    const result = await installTeamRemoteSkills(team, {
      runner: async (request) => {
        calls += 1;
        return fakeRunner(request);
      },
      logger: noopLogger,
    });
    assert.equal(calls, 0);
    assert.equal(result.skipped, true);
    assert.deepEqual(result.installed, ["a"]);
  });

  it("removes stale skills when the declared list changes", async () => {
    const root = tempRoot();
    await installTeamRemoteSkills(teamWith(root, ["old"]), {
      runner: fakeRunner,
      logger: noopLogger,
    });
    await installTeamRemoteSkills(teamWith(root, ["new"]), {
      runner: fakeRunner,
      logger: noopLogger,
    });
    assert.equal(existsSync(join(root, "skills", "old")), false);
    assert.ok(existsSync(join(root, "skills", "new", "SKILL.md")));
  });

  it("fails clearly when the CLI produces no SKILL.md", async () => {
    const root = tempRoot();
    await assert.rejects(
      installTeamRemoteSkills(teamWith(root, ["a"]), {
        runner: async () => ({}),
        logger: noopLogger,
      }),
      /No SKILL.md found/,
    );
  });

  it("fails clearly when the CLI command fails", async () => {
    const root = tempRoot();
    await assert.rejects(
      installTeamRemoteSkills(teamWith(root, ["a"]), {
        runner: async () => {
          throw new Error("boom");
        },
        logger: noopLogger,
      }),
      /Failed to install remote skills for team "remote": boom/,
    );
  });
});
