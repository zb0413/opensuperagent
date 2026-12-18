import { it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { loadSkillsFromDir } from "@tomsun28/pizza";
import { FIXTURE_WORKS, setFixtureTeams, temporaryApp } from "./helpers/harness.js";
import { importDefinitionFile, parseDefinitionFile } from "../src/catalog/import.js";

function pythonCommand(): string {
  for (const command of ["python3", "python"]) {
    try {
      execFileSync(command, ["--version"], { stdio: "ignore" });
      return command;
    } catch {
      // Try the next interpreter name.
    }
  }
  throw new Error("Python is required to run the data-quality skill");
}

it("keeps agent-specific submission syntax out of triage worker definitions", (t) => {
  const previous = process.env.DEFAULT_AGENT_TYPE;
  process.env.DEFAULT_AGENT_TYPE = "pi";
  t.after(() => {
    if (previous === undefined) delete process.env.DEFAULT_AGENT_TYPE;
    else process.env.DEFAULT_AGENT_TYPE = previous;
  });
  for (const relative of [
    "teams/requirements/definitions/requirements-triage.yaml",
    "teams/developer/definitions/dev-triage.yaml",
    "teams/devops/definitions/devops-triage.yaml",
  ]) {
    const spec = parseDefinitionFile(resolve(relative));
    const prompt = spec.systemPrompt ?? "";
    assert.doesNotMatch(prompt, /<<'RESULT'|--json|_submit_result\s+--/);
    assert.doesNotMatch(prompt, /call the cli tool/i);
    assert.match(prompt, /_submit_result/);
    assert.match(prompt, /handoff/);
  }
});

it("imports all specialized Workers with valid tools, useful skills and immutable per-Task snapshots", async () => {
  const h = await temporaryApp(undefined, (config) =>
    setFixtureTeams(config, FIXTURE_WORKS, "dev-triage"),
  );
  try {
    const definitions = await h.app.store.catalog.listActiveDefinitions();
    const skills = await h.app.store.catalog.listSkills();
    assert.equal(definitions.length, 6);
    assert.equal(skills.length, 10);
    const allowed = new Set(["_read", "_write", "_edit", "_skill"]);
    for (const definition of definitions) {
      assert.ok(definition.systemPrompt.length > 50);
      assert.ok(definition.tools.every((tool) => allowed.has(tool)));
      assert.equal(new Set(definition.tools).size, definition.tools.length);
      assert.ok(Array.isArray(definition.skills));
      for (const name of definition.skills)
        assert.ok(
          skills.some((skill) => skill.name === name),
          `${definition.id} references missing ${name}`,
        );
      const origin = (await h.app.submitConsole({
        text: `Simulate ${definition.id}`,
      })).trigger;
      const { taskId } = await h.app.routerTools.startTask({
        sessionId: "router",
        runId: "catalog-test",
        toolCallId: `start-${definition.id}`,
        triggerIds: [origin.id],
        definition: definition.id,
        objective: `Simulate ${definition.id}`,
      });
      const listed = loadSkillsFromDir({ dir: h.app.paths.taskSkills(taskId), source: "task" }).skills;
      assert.deepEqual(listed.map((skill) => skill.name).sort(), [...definition.skills].sort());
      for (const name of definition.skills) {
        const path = join(h.app.paths.taskSkills(taskId), name, "SKILL.md");
        assert.ok(existsSync(path));
        assert.ok(readFileSync(path, "utf8").includes(name));
      }
      if (definition.id === "plan") {
        const path = join(
          h.app.paths.taskSkills(taskId),
          "development-task-breakdown/SKILL.md",
        );
        const before = readFileSync(path, "utf8");
        await h.app.store.catalog.replaceSkillFiles("development-task-breakdown", [
          {
            path: "SKILL.md",
            content: Buffer.from("changed catalog"),
            mode: 0o644,
          },
        ]);
        assert.equal(readFileSync(path, "utf8"), before);
      }
    }
  } finally {
    await h.close();
  }
});

it("executes the bundled data-quality script against missing, duplicate and inconsistent CSV rows", async () => {
  const h = await temporaryApp();
  try {
    h.app.workspaces.ensureTaskWorkspace("csv-test");
    const { writeFileSync } = await import("node:fs");
    const path = join(h.app.paths.workspace("csv-test"), "fixture.csv");
    const csv = "id,score\na,10\nb,\na,10\nc\n";
    writeFileSync(path, csv);
    const result = JSON.parse(
      execFileSync(
        pythonCommand(),
        ["teams/developer/skills/data-quality/scripts/profile_csv.py", path],
        { encoding: "utf8" },
      ),
    );
    assert.equal(result.rows, 4);
    assert.equal(result.duplicate_rows, 1);
    assert.equal(result.blank_by_column.score, 2);
    assert.equal(result.inconsistent_width_rows, 1);
    assert.equal(readFileSync(path, "utf8"), csv);
  } finally {
    await h.close();
  }
});

it("rejects deprecated imported tools with a migration message and leaves the input untouched", async () => {
  const h = await temporaryApp();
  try {
    const base = (await h.app.store.catalog.getDefinition("plan"))!;
    for (const tool of ["cli", "read", "exec", "start", "stop", "skill", "submit_result", "_submit_result", "unknown_tool"]) {
      const spec = { ...base, tools: [tool] };
      const path = join(h.dir, `${tool}.json`);
      const content = JSON.stringify(spec);
      writeFileSync(path, content);
      await assert.rejects(() => importDefinitionFile(h.app.store, path), /obsolete or unsupported|registered automatically/);
      assert.equal(readFileSync(path, "utf8"), content);
      assert.deepEqual(await h.app.store.catalog.getDefinition(base.id), base);
    }
  } finally { await h.close(); }
});

it("expands environment references with defaults in worker definition files", (t) => {
  const names = ["OSA_TEST_DEF_MODEL", "OSA_TEST_DEF_PROVIDER"];
  const previous = new Map(names.map((name) => [name, process.env[name]]));
  delete process.env.OSA_TEST_DEF_MODEL;
  delete process.env.OSA_TEST_DEF_PROVIDER;
  t.after(() => {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  const dir = mkdtempSync(join(tmpdir(), "osa-def-env-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "probe.yaml");
  writeFileSync(
    path,
    [
      "id: probe",
      "description: probe",
      "systemPrompt: probe",
      'model: "${OSA_TEST_DEF_MODEL:- fallback-model}"',
      'provider: "${OSA_TEST_DEF_PROVIDER:- fallback-provider}"',
      "tools: [_read]",
      "skills: []",
      "",
    ].join("\n"),
  );

  const spec = parseDefinitionFile(path);
  assert.equal(spec.model, "fallback-model");
  assert.equal(spec.provider, "fallback-provider");

  process.env.OSA_TEST_DEF_MODEL = "custom-model";
  process.env.OSA_TEST_DEF_PROVIDER = "custom-provider";
  const resolved = parseDefinitionFile(path);
  assert.equal(resolved.model, "custom-model");
  assert.equal(resolved.provider, "custom-provider");
});
