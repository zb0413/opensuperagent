import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { importSeed, importSkillDir, parseDefinitionFile, parseSkillFrontmatter } from "../src/catalog/index.js";
import { TRIAGE_CORE_PROMPT } from "../src/triage/prompts.js";
import { temporaryStore } from "./helpers/harness.js";

describe("YAML seed configuration", () => {
  it("parses YAML worker definitions by file extension", () => {
    const dir = mkdtempSync(join(tmpdir(), "osa-yamldef-"));
    try {
      const path = join(dir, "worker.yaml");
      writeFileSync(
        path,
        [
          "id: custom",
          'description: "A custom worker"',
          'systemPrompt: "Do the work carefully."',
          "model: worker-fast",
          "agent_type: pi",
          "tools:",
          "  - _read",
          "  - _skill",
          "skills:",
          "  - git-workflow",
          "cli:",
          "  allowShell: false",
        ].join("\n"),
      );
      const spec = parseDefinitionFile(path);
      assert.equal(spec.id, "custom");
      assert.equal(spec.agent_type, "pi");
      assert.equal(spec.description, "A custom worker");
      assert.deepEqual(spec.tools, ["_read", "_skill"]);
      assert.equal(spec.cli?.allowShell, false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("parses provider and optional model params from worker definitions", () => {
    const dir = mkdtempSync(join(tmpdir(), "osa-yamlmodel-"));
    try {
      const path = join(dir, "worker.yaml");
      writeFileSync(
        path,
        [
          "id: custom",
          'description: "A custom worker"',
          'systemPrompt: "Do the work carefully."',
          "model: worker-strong",
          "provider: DeepSeek",
          "maxTokens: 4096",
          "contextWindow: 128000",
          "temperature: 0.2",
          "topP: 0.95",
          "samplingParams:",
          "  top_k: 20",
          "  repetition_penalty: 1.05",
          "tools:",
          "  - _read",
          "skills: []",
        ].join("\n"),
      );
      const spec = parseDefinitionFile(path);
      assert.equal(spec.provider, "DeepSeek");
      assert.equal(spec.maxTokens, 4096);
      assert.equal(spec.contextWindow, 128000);
      assert.equal(spec.temperature, 0.2);
      assert.equal(spec.topP, 0.95);
      assert.deepEqual(spec.samplingParams, {
        top_k: 20,
        repetition_penalty: 1.05,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("parses and validates a definition-level max_calls", () => {
    const dir = mkdtempSync(join(tmpdir(), "osa-yamlbudget-"));
    try {
      const path = join(dir, "worker.yaml");
      const write = (value: string) =>
        writeFileSync(
          path,
          [
            "id: custom",
            'description: "A custom worker"',
            'systemPrompt: "Do the work carefully."',
            "model: worker-fast",
            `max_calls: ${value}`,
            "tools:",
            "  - _read",
            "skills: []",
          ].join("\n"),
        );
      write("5");
      assert.equal(parseDefinitionFile(path).max_calls, 5);
      write("0");
      assert.throws(() => parseDefinitionFile(path), /max_calls/);
      write("1.5");
      assert.throws(() => parseDefinitionFile(path), /max_calls/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("prefers YAML over JSON with the same base name", async () => {
    const dir = mkdtempSync(join(tmpdir(), "osa-yamlpriority-"));
    try {
      const seedRoot = join(dir, "seed");
      const defDir = join(seedRoot, "definitions");
      mkdirSync(defDir, { recursive: true });
      writeFileSync(
        join(defDir, "worker.json"),
        JSON.stringify({
          id: "worker",
          description: "from JSON",
          systemPrompt: "JSON prompt",
          model: "worker-fast",
          tools: ["_read"],
          skills: [],
        }),
      );
      writeFileSync(
        join(defDir, "worker.yaml"),
        [
          "id: worker",
          'description: "from YAML"',
          'systemPrompt: "YAML prompt"',
          "model: worker-fast",
          "tools:",
          "  - _read",
          "skills: []",
        ].join("\n"),
      );

      const h = await temporaryStore();
      try {
        const imported = await importSeed(h.store, seedRoot);
        assert.deepEqual(imported.definitions, ["worker"]);
        assert.equal((await h.store.catalog.getDefinition("worker"))?.description, "from YAML");
      } finally {
        await h.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("applies YAML definitions last so they override JSON definitions by ID", async () => {
    const dir = mkdtempSync(join(tmpdir(), "osa-yamlid-"));
    try {
      const seedRoot = join(dir, "seed");
      const defDir = join(seedRoot, "definitions");
      mkdirSync(defDir, { recursive: true });
      writeFileSync(
        join(defDir, "a-json.json"),
        JSON.stringify({
          id: "shared",
          description: "JSON id",
          systemPrompt: "JSON prompt",
          model: "worker-fast",
          tools: ["_read"],
          skills: [],
        }),
      );
      writeFileSync(
        join(defDir, "z-yaml.yml"),
        [
          "id: shared",
          'description: "YAML id"',
          'systemPrompt: "YAML prompt"',
          "model: worker-fast",
          "tools:",
          "  - _read",
          "skills: []",
        ].join("\n"),
      );

      const h = await temporaryStore();
      try {
        await importSeed(h.store, seedRoot);
        assert.equal((await h.store.catalog.getDefinition("shared"))?.description, "YAML id");
      } finally {
        await h.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("parses SKILL.md frontmatter with quoted YAML values", () => {
    const result = parseSkillFrontmatter(
      '---\nname: "quoted-skill"\ndescription: "A: description with colon"\n---\n\nbody\n',
    );
    assert.equal(result.name, "quoted-skill");
    assert.equal(result.description, "A: description with colon");
    assert.equal(result.body, "\nbody\n");
  });

  it("lets skill.yaml override SKILL.md frontmatter", async () => {
    const dir = mkdtempSync(join(tmpdir(), "osa-yamlskill-"));
    try {
      const skillDir = join(dir, "skill");
      mkdirSync(skillDir, { recursive: true });
      writeFileSync(
        join(skillDir, "SKILL.md"),
        ["---", "name: frontmatter-name", "description: frontmatter description", "---", "", "# Body"].join("\n"),
      );
      writeFileSync(
        join(skillDir, "skill.yaml"),
        ['name: yaml-name', 'description: "YAML description"'].join("\n"),
      );

      const h = await temporaryStore();
      try {
        const name = await importSkillDir(h.store, skillDir);
        assert.equal(name, "yaml-name");
        assert.equal((await h.store.catalog.listSkills()).find((s) => s.name === "yaml-name")?.description, "YAML description");
        assert.equal((await h.store.catalog.getSkillFiles("yaml-name")).some((f) => f.path === "skill.yaml"), true);
      } finally {
        await h.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("ships plan as a decomposition-only worker and records triage completion duties", async () => {
    const h = await temporaryStore();
    try {
      await importSeed(h.store, resolve("teams/developer"));
      const plan = (await h.store.catalog.getDefinition("plan"))!;
      assert.deepEqual(plan.tools, ["_read", "_write", "_edit", "_skill"]);
      assert.equal(plan.cli?.allowShell, false);
      assert.deepEqual(plan.skills, ["development-task-breakdown"]);
      assert.equal(plan.tools.includes("_edit"), true);
      assert.match(plan.systemPrompt, /阶段 A|阶段 B|_edit --op search/);
      const triage = (await h.store.catalog.getDefinition("dev-triage"))!;
      assert.match(triage.systemPrompt, /只做分流与派发/);
      assert.match(triage.systemPrompt, /## 转发规则/);
      assert.doesNotMatch(triage.systemPrompt, /## Worker 完成通知与继续派发/);
      assert.match(TRIAGE_CORE_PROMPT, /worker_completion/);
      assert.match(TRIAGE_CORE_PROMPT, /人工确认/);
      const skill = await h.store.catalog.getSkillFiles("development-task-breakdown");
      assert.ok(skill.some((file) => /只做拆解|only decomposes/.test(file.content.toString("utf8"))));
    } finally {
      await h.close();
    }
  });
});
