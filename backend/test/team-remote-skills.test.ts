import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { importSeed } from "../src/catalog/index.js";
import { installTeamRemoteSkills, loadTeams } from "../src/team/index.js";
import type { SkillCommandRunner } from "../src/team/remote-skills.js";
import { temporaryStore } from "./helpers/harness.js";

const runner: SkillCommandRunner = async ({ cwd, args }) => {
  const agentIndex = args.indexOf("--agent");
  const agent = agentIndex >= 0 ? args[agentIndex + 1]! : "codex";
  const skill = args[args.indexOf("--skill") + 1]!;
  const dir = join(cwd, agent, "skills", skill);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "SKILL.md"),
    `---\nname: ${skill}\ndescription: ${skill} skill\n---\n\nUse this skill.\n`,
    "utf8",
  );
  return {};
};

describe("team remote skills integration", () => {
  it("installs, imports, and exposes skills to the worker whitelist", async () => {
    const teamsRoot = mkdtempSync(join(tmpdir(), "osa-team-remote-integration-"));
    const pack = join(teamsRoot, "requirements-grill");
    mkdirSync(join(pack, "definitions"), { recursive: true });
    writeFileSync(
      join(pack, "config.yml"),
      `active: true
id: requirements-grill
description: Requirements team
triage: requirements-grill
workers:
  - requirements-grill
remoteSkills:
  - source: mattpocock/skills
    skills:
      - grill-with-docs
`,
      "utf8",
    );
    writeFileSync(
      join(pack, "definitions", "requirements-grill.yaml"),
      `id: requirements-grill
description: Requirements worker
systemPrompt: Use the grill-with-docs skill.
model: test-model
agent_type: pizza
tools: [_read, _skill]
skills: [grill-with-docs]
`,
      "utf8",
    );

    const previousAgentType = process.env.DEFAULT_AGENT_TYPE;
    process.env.DEFAULT_AGENT_TYPE = "pizza";
    const { store, close } = await temporaryStore();
    try {
      const [team] = loadTeams(teamsRoot);
      assert.ok(team);
      assert.deepEqual(team.remoteSkills, [
        {
          source: "mattpocock/skills",
          skills: ["grill-with-docs"],
          agent: "codex",
        },
      ]);

      const installed = await installTeamRemoteSkills(team, {
        runner,
        logger: () => {},
      });
      assert.deepEqual(installed.installed, ["grill-with-docs"]);

      const imported = await importSeed(store, pack);
      assert.ok(imported.skills.includes("grill-with-docs"));
      const definition = await store.catalog.getDefinition("requirements-grill");
      assert.deepEqual(definition?.skills, ["grill-with-docs"]);
      const files = await store.catalog.getSkillFiles("grill-with-docs");
      assert.ok(files.some((file) => file.path === "SKILL.md"));
    } finally {
      await close();
      rmSync(teamsRoot, { recursive: true, force: true });
      if (previousAgentType === undefined) delete process.env.DEFAULT_AGENT_TYPE;
      else process.env.DEFAULT_AGENT_TYPE = previousAgentType;
    }
  });
});
