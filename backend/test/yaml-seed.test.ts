import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/storage/index.js";
import { importSeed, importSkillDir, parseDefinitionFile, parseSkillFrontmatter } from "../src/catalog/index.js";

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
      assert.equal(spec.description, "A custom worker");
      assert.deepEqual(spec.tools, ["_read", "_skill"]);
      assert.equal(spec.cli?.allowShell, false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("prefers YAML over JSON with the same base name", () => {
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

      const store = Store.open(join(dir, "state.sqlite"));
      try {
        const imported = importSeed(store, seedRoot);
        assert.deepEqual(imported.definitions, ["worker"]);
        assert.equal(store.catalog.getDefinition("worker")?.description, "from YAML");
      } finally {
        store.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("applies YAML definitions last so they override JSON definitions by ID", () => {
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

      const store = Store.open(join(dir, "state.sqlite"));
      try {
        importSeed(store, seedRoot);
        assert.equal(store.catalog.getDefinition("shared")?.description, "YAML id");
      } finally {
        store.close();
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

  it("lets skill.yaml override SKILL.md frontmatter", () => {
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

      const store = Store.open(join(dir, "state.sqlite"));
      try {
        const name = importSkillDir(store, skillDir);
        assert.equal(name, "yaml-name");
        assert.equal(store.catalog.listSkills().find((s) => s.name === "yaml-name")?.description, "YAML description");
        assert.equal(store.catalog.getSkillFiles("yaml-name").some((f) => f.path === "skill.yaml"), true);
      } finally {
        store.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
