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
import { validateWorkerMaxCalls, validateWorkerTools } from "../worker/definition.js";
import { expandEnvReferences } from "../env.js";

export function parseSkillFrontmatter(content: string): {
  name: string;
  description: string;
  body: string;
} {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!match) throw new Error("SKILL.md missing frontmatter");
  const parsed = parseYaml(match[1]!) as { name?: unknown; description?: unknown } | null;
  const name = typeof parsed?.name === "string" ? parsed.name.trim() : "";
  const description = typeof parsed?.description === "string" ? parsed.description.trim() : "";
  if (!name || !description)
    throw new Error("SKILL.md frontmatter requires name and description");
  return { name, description, body: match[2]! };
}

function walkFiles(dir: string, base = dir): { path: string; abs: string; mode: number }[] {
  const out: { path: string; abs: string; mode: number }[] = [];
  for (const name of readdirSync(dir)) {
    const abs = join(dir, name);
    const st = statSync(abs);
    if (st.isDirectory()) out.push(...walkFiles(abs, base));
    else out.push({ path: relative(base, abs).split("\\").join("/"), abs, mode: st.mode & 0o777 });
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

export function parseDefinitionFile(filePath: string): WorkerDefinitionSpec {
  const raw = readFileSync(filePath, "utf8");
  const parsed = (isYamlDefinition(filePath) ? parseYaml(raw) : JSON.parse(raw)) as WorkerDefinitionSpec;
  if (!parsed || typeof parsed !== "object") throw new Error(`Invalid worker definition: ${filePath}`);
  const expanded = expandEnvReferences(parsed, filePath) as WorkerDefinitionSpec;
  validateWorkerMaxCalls(expanded);
  return expanded;
}

export async function importDefinitionFile(
  store: Store,
  filePath: string,
): Promise<WorkerDefinitionSpec> {
  const spec = parseDefinitionFile(filePath);
  if (!spec.id || !spec.systemPrompt || !Array.isArray(spec.tools))
    throw new Error(`Invalid worker definition: ${filePath}`);
  if (!Array.isArray(spec.skills)) spec.skills = [];
  validateWorkerTools(spec);
  await store.catalog.upsertDefinition(spec, true);
  return spec;
}

function readSkillYamlConfig(skillDir: string): { name?: string; description?: string } {
  for (const fileName of ["skill.yaml", "skill.yml"]) {
    const path = join(skillDir, fileName);
    if (!existsSync(path)) continue;
    const parsed = parseYaml(readFileSync(path, "utf8")) as { name?: unknown; description?: unknown } | null;
    return {
      name: typeof parsed?.name === "string" ? parsed.name.trim() : undefined,
      description: typeof parsed?.description === "string" ? parsed.description.trim() : undefined,
    };
  }
  return {};
}

export async function importSkillDir(store: Store, skillDir: string): Promise<string> {
  const skillMd = join(skillDir, "SKILL.md");
  if (!existsSync(skillMd)) throw new Error(`No SKILL.md in ${skillDir}`);
  const frontmatter = parseSkillFrontmatter(readFileSync(skillMd, "utf8"));
  const yamlConfig = readSkillYamlConfig(skillDir);
  const name = yamlConfig.name || frontmatter.name;
  const description = yamlConfig.description || frontmatter.description;
  await store.catalog.upsertSkill(name, description);
  const files = walkFiles(skillDir).map((f) => ({
    path: f.path,
    content: readFileSync(f.abs),
    mode: f.mode,
  }));
  await store.catalog.replaceSkillFiles(name, files);
  return name;
}

export interface SeedImportDirs {
  /** Absolute directory containing definition files; defaults to <seedRoot>/definitions. */
  definitionsDir?: string;
  /** Absolute directory containing skill directories; defaults to <seedRoot>/skills. */
  skillsDir?: string;
}

export async function importSeed(
  store: Store,
  seedRoot: string,
  dirs: SeedImportDirs = {},
): Promise<{ definitions: string[]; skills: string[] }> {
  const definitions: string[] = [];
  const skills: string[] = [];

  const defDir = dirs.definitionsDir ?? join(seedRoot, "definitions");
  if (existsSync(defDir)) {
    const candidates = readdirSync(defDir).filter(isDefinitionFile);
    const byBase = new Map<string, string>();
    for (const name of candidates) {
      const base = basename(name, extname(name));
      const existing = byBase.get(base);
      if (!existing || (isYamlDefinition(name) && !isYamlDefinition(existing)))
        byBase.set(base, name);
    }
    const ordered = [...byBase.values()].sort((a, b) =>
      Number(isYamlDefinition(a)) - Number(isYamlDefinition(b)),
    );
    for (const name of ordered) {
      const spec = await importDefinitionFile(store, join(defDir, name));
      if (!definitions.includes(spec.id)) definitions.push(spec.id);
    }
  }

  const skillsDir = dirs.skillsDir ?? join(seedRoot, "skills");
  if (existsSync(skillsDir)) {
    for (const name of readdirSync(skillsDir)) {
      const dir = join(skillsDir, name);
      if (!statSync(dir).isDirectory()) continue;
      skills.push(await importSkillDir(store, dir));
    }
  }
  return { definitions, skills };
}

export async function snapshotSkillsForTask(
  store: Store,
  skillNames: string[],
  destRoot: string,
): Promise<void> {
  mkdirSync(destRoot, { recursive: true });
  for (const name of skillNames) {
    const files = await store.catalog.getSkillFiles(name);
    for (const f of files) {
      const target = join(destRoot, name, f.path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, f.content);
      try {
        chmodSync(target, f.mode);
      } catch {
        /* ignore */
      }
    }
  }
}
