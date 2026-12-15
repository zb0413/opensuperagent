#!/usr/bin/env node
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  loadConfig,
  discoverConfigPath,
  defaultConfigDir,
  type AppConfig,
} from "./config.js";
import { DataPaths } from "./paths.js";
import { Store } from "./storage/index.js";
import { importSeed, importDefinitionFile, importSkillDir } from "./catalog/index.js";
import { installTeamRemoteSkills, loadTeams } from "./team/index.js";
import { ensureDataDirs, App } from "./app.js";
import { ApiServer } from "./api/index.js";
import { logger } from "./logging/index.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const VERSION = (
  JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { version: string }
).version;

async function main(): Promise<void> {
  const [cmd, ...args] = process.argv.slice(2);

  switch (cmd) {
    case "--version":
    case "-v":
      logger.info(`opensuperagent ${VERSION}`);
      break;
    case "--help":
    case "-h":
      printHelp();
      break;
    case "init":
      await cmdInit(args);
      break;
    case "serve":
      await cmdServe(args);
      break;
    case "def":
      await cmdDef(args);
      break;
    case "skill":
      await cmdSkill(args);
      break;
    case "help":
    case undefined:
      printHelp();
      break;
    default:
      logger.error(`Unknown command: ${cmd}`);
      printHelp();
      process.exit(1);
  }
}

function printHelp(): void {
  logger.info(`opensuperagent <command>

Commands:
  init [--config path]     Create data dirs, migrate schema, import seed
  serve [--config path]    Start main process (API + loops)
  def import <file>        Import a worker definition (.json/.yaml/.yml)
  def export <id>          Print definition JSON
  skill import <dir>       Import a skill directory (SKILL.md, optional skill.yaml)
  skill list               List skills

Options:
  -h, --help               Show this help
  -v, --version            Show version
`);
}

function configPathFromArgs(args: string[]): string | undefined {
  const i = args.indexOf("--config");
  if (i < 0) return undefined;
  const path = args[i + 1];
  if (!path || path.startsWith("-")) {
    throw new Error("--config requires a file path");
  }
  return path;
}

/** Import definitions and skills from every configured team pack. */
async function importTeamPacks(store: Store, config: AppConfig) {
  const teamsRoot = resolve(ROOT, config.teams_dir);
  const teams = config.teams.length ? config.teams : loadTeams(teamsRoot);
  const definitions: string[] = [];
  const skills: string[] = [];
  for (const team of teams) {
    const packRoot = team.root ?? join(teamsRoot, team.id);
    await installTeamRemoteSkills({ ...team, root: packRoot });
    const imported = await importSeed(store, packRoot);
    for (const id of imported.definitions)
      if (!definitions.includes(id)) definitions.push(id);
    for (const name of imported.skills)
      if (!skills.includes(name)) skills.push(name);
    const missing = team.workers.filter(
      (id) => !imported.definitions.includes(id),
    );
    if (missing.length)
      throw new Error(
        `Team "${team.id}" references missing worker definitions: ${missing.join(", ")}`,
      );
  }
  return { definitions, skills };
}

async function cmdInit(args: string[]): Promise<void> {
  const configPath =
    discoverConfigPath(configPathFromArgs(args)) ?? join(defaultConfigDir(), "config.yaml");
  if (!existsSync(configPath)) {
    mkdirSync(dirname(configPath), { recursive: true });
    copyFileSync(join(ROOT, "config.example.yaml"), configPath);
    logger.info(`Wrote ${configPath}`);
  }

  const config = loadConfig(configPath);
  ensureDataDirs(config.instance.data_root);
  const paths = new DataPaths(config.instance.data_root);
  const store = await Store.open(config);

  const imported = await importTeamPacks(store, config);
  logger.info(`Data root: ${paths.root}`);
  logger.info(`Definitions: ${imported.definitions.join(", ") || "(none)"}`);
  logger.info(`Skills: ${imported.skills.join(", ") || "(none)"}`);
  await store.close();
  logger.info("Init complete.");
}

async function cmdServe(args: string[]): Promise<void> {
  const config = loadConfig(configPathFromArgs(args));
  ensureDataDirs(config.instance.data_root);
  const store = await Store.open(config);
  const imported = await importTeamPacks(store, config);
  await store.close();
  if (imported.definitions.length)
    logger.info(
      `Definitions refreshed from env: ${imported.definitions.join(", ")}`,
    );
  const app = await App.create(config);
  const api = new ApiServer(app);

  const shutdown = async () => {
    logger.info("\nShutting down…");
    await api.stop();
    await app.stop();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());

  await app.start();
  await api.start();
}

async function cmdDef(args: string[]): Promise<void> {
  const [sub, fileOrId] = args;
  const config = loadConfig(configPathFromArgs(args));
  const store = await Store.open(config);

  if (sub === "import") {
    if (!fileOrId) throw new Error("def import <file.json|.yaml|.yml>");
    const spec = await importDefinitionFile(store, resolve(fileOrId));
    logger.info(`Imported definition ${spec.id}`);
  } else if (sub === "export") {
    if (!fileOrId) throw new Error("def export <id>");
    const spec = await store.catalog.getDefinition(fileOrId);
    if (!spec) throw new Error(`Unknown definition: ${fileOrId}`);
    logger.info(JSON.stringify(spec, null, 2));
  } else {
    throw new Error("def import|export");
  }
  await store.close();
}

async function cmdSkill(args: string[]): Promise<void> {
  const [sub, dir] = args;
  const config = loadConfig(configPathFromArgs(args));
  const store = await Store.open(config);

  if (sub === "import") {
    if (!dir) throw new Error("skill import <dir>");
    const name = await importSkillDir(store, resolve(dir));
    logger.info(`Imported skill ${name}`);
  } else if (sub === "list") {
    for (const s of await store.catalog.listSkills()) {
      logger.info(`${s.name}\t${s.description}`);
    }
  } else {
    throw new Error("skill import|list");
  }
  await store.close();
}

main().catch((err) => {
  logger.error(err);
  process.exit(1);
});
