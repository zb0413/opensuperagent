import {
  readdirSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  chmodSync,
  statSync,
  existsSync,
} from "node:fs";
import { join, relative, dirname, extname, basename } from "node:path";
import { parse as parseYaml } from "yaml";
import type { Store } from "../storage/index.js";
import type { WorkerDefinitionSpec } from "../types.js";
import { validateWorkerTools } from "../worker/definition.js";

/** Parse YAML frontmatter from SKILL.md (name + description only). */
export function parseSkillFrontmatter(content: string): {
  name: string;
  description: string;
  body: string;
} {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!match) {
    throw new Error("SKILL.md missing frontmatter");
  }
  const parsed = parseYaml(match[1]!) as { name?: unknown; description?: unknown } | null;
  const name = typeof parsed?.name === "string" ? parsed.name.trim() : "";
  const description = typeof parsed?.description === "string" ? parsed.description.trim() : "";
  if (!name || !description) {
    throw new Error("SKILL.md frontmatter requires name and description");
  }
  return { name, description, body: match[2]! };
}

function walkFiles(
  dir: string,
  base = dir,
): { path: string; abs: string; mode: number }[] {
  const out: { path: string; abs: string; mode: number }[] = [];
  for (const name of readdirSync(dir)) {
    const abs = join(dir, name);
    const st = statSync(abs);
    if (st.isDirectory()) {
      out.push(...walkFiles(abs, base));
    } else {
      out.push({
        path: relative(base, abs).split("\\").join("/"),
        abs,
        mode: st.mode & 0o777,
      });
    }
  }
  return out;
}

const DEFINITION_EXTENSIONS = [".json", ".yaml", ".yml"] as const;

type DefinitionExtension = (typeof DEFINITION_EXTENSIONS)[number];

function isDefinitionFile(name: string): name is `${string}${DefinitionExtension}` {
  return DEFINITION_EXTENSIONS.some((ext) => name.toLowerCase().endsWith(ext));
}

function isYamlDefinition(name: string): boolean {
  const ext = extname(name).toLowerCase();
  return ext === ".yaml" || ext === ".yml";
}

/** Parse a worker definition from JSON or YAML based on its file extension. */
export function parseDefinitionFile(filePath: string): WorkerDefinitionSpec {
  const raw = readFileSync(filePath, "utf8");
  const spec = (
    isYamlDefinition(filePath) ? parseYaml(raw) : JSON.parse(raw)
  ) as WorkerDefinitionSpec;
  if (!spec || typeof spec !== "object") {
    throw new Error(`Invalid worker definition: ${filePath}`);
  }
  return spec;
}

export function importDefinitionFile(
  store: Store,
  filePath: string,
): WorkerDefinitionSpec {
  const spec = parseDefinitionFile(filePath);
  if (!spec.id || !spec.systemPrompt || !Array.isArray(spec.tools)) {
    throw new Error(`Invalid worker definition: ${filePath}`);
  }
  validateWorkerTools(spec);
  store.catalog.upsertDefinition(spec, true);
  return spec;
}

/** Read optional skill.yaml/skill.yml; its fields override SKILL.md frontmatter. */
function readSkillYamlConfig(
  skillDir: string,
): { name?: string; description?: string } {
  for (const fileName of ["skill.yaml", "skill.yml"]) {
    const path = join(skillDir, fileName);
    if (!existsSync(path)) continue;
    const parsed = parseYaml(readFileSync(path, "utf8")) as {
      name?: unknown;
      description?: unknown;
    } | null;
    return {
      name: typeof parsed?.name === "string" ? parsed.name.trim() : undefined,
      description:
        typeof parsed?.description === "string" ? parsed.description.trim() : undefined,
    };
  }
  return {};
}

export function importSkillDir(store: Store, skillDir: string): string {
  const skillMd = join(skillDir, "SKILL.md");
  if (!existsSync(skillMd)) {
    throw new Error(`No SKILL.md in ${skillDir}`);
  }
  const raw = readFileSync(skillMd, "utf8");
  const frontmatter = parseSkillFrontmatter(raw);
  const yamlConfig = readSkillYamlConfig(skillDir);
  const name = yamlConfig.name || frontmatter.name;
  const description = yamlConfig.description || frontmatter.description;
  store.catalog.upsertSkill(name, description);
  const files = walkFiles(skillDir).map((f) => ({
    path: f.path,
    content: readFileSync(f.abs),
    mode: f.mode,
  }));
  store.catalog.replaceSkillFiles(name, files);
  return name;
}

/**
 * Import worker definitions from seed/definitions/ (supports .json, .yaml, .yml)
 * and each seed/skills/<name>/ directory.
 *
 * YAML definitions take priority: when a YAML file shares a base name with a
 * JSON file, the YAML file is used; when IDs collide across files, YAML files
 * are applied last so they override JSON definitions in the catalog.
 */
export function importSeed(
  store: Store,
  seedRoot: string,
): { definitions: string[]; skills: string[] } {
  const definitions: string[] = [];
  const skills: string[] = [];

  const defDir = join(seedRoot, "definitions");
  if (existsSync(defDir)) {
    const candidates = readdirSync(defDir).filter(isDefinitionFile);

    // Group by base name so a YAML file replaces a JSON sibling with the same name.
    const byBase = new Map<string, string>();
    for (const name of candidates) {
      const base = basename(name, extname(name));
      const existing = byBase.get(base);
      if (!existing || (isYamlDefinition(name) && !isYamlDefinition(existing))) {
        byBase.set(base, name);
      }
    }

    // Apply JSON first, YAML last (YAML wins on ID conflicts via upsert).
    const ordered = [...byBase.values()].sort((a, b) => {
      const aYaml = isYamlDefinition(a);
      const bYaml = isYamlDefinition(b);
      return Number(aYaml) - Number(bYaml);
    });

    for (const name of ordered) {
      const spec = importDefinitionFile(store, join(defDir, name));
      if (!definitions.includes(spec.id)) definitions.push(spec.id);
    }
  }

  const skillsDir = join(seedRoot, "skills");
  if (existsSync(skillsDir)) {
    for (const name of readdirSync(skillsDir)) {
      const dir = join(skillsDir, name);
      if (!statSync(dir).isDirectory()) continue;
      skills.push(importSkillDir(store, dir));
    }
  }

  return { definitions, skills };
}

/** Snapshot skill files for a task into tasks/<id>/skills/. */
export function snapshotSkillsForTask(
  store: Store,
  skillNames: string[],
  destRoot: string,
): void {
  mkdirSync(destRoot, { recursive: true });
  for (const name of skillNames) {
    const files = store.catalog.getSkillFiles(name);
    for (const f of files) {
      const target = join(destRoot, name, f.path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, f.content);
      try {
        chmodSync(target, f.mode);
      } catch {
        /* ignore on platforms without chmod */
      }
    }
  }
}
