import { spawn, type SpawnOptions } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseSkillFrontmatter } from "../catalog/import.js";
import type { RemoteSkillSpec, TeamSpec } from "../types.js";
import { logger } from "../logging/index.js";

const LOCK_FILE = ".remote-skills.lock.json";
const STAGING_PREFIX = ".skills-install-";
const DEFAULT_AGENT = "codex";
const DEFAULT_TIMEOUT_MS = 300_000;
const SKIP_INSTALL_ENV = "OPENSUPERAGENT_SKIP_REMOTE_SKILL_INSTALL";

export type SkillInstallLogger = (message: string) => void;

export interface SkillCommandRequest {
  command: string;
  args: string[];
  cwd: string;
  timeoutMs: number;
}

export interface SkillCommandResult {
  stdout?: string;
  stderr?: string;
}

export type SkillCommandRunner = (
  request: SkillCommandRequest,
) => Promise<SkillCommandResult>;

export interface RemoteSkillInstallResult {
  installed: string[];
  skipped: boolean;
}

export interface InstallRemoteSkillsOptions {
  runner?: SkillCommandRunner;
  logger?: SkillInstallLogger;
  timeoutMs?: number;
}

interface RemoteSkillLockEntry {
  hash: string;
  source: string;
  agent: string;
  skills: string[];
}

interface RemoteSkillLock {
  version: 1;
  entries: Record<string, RemoteSkillLockEntry>;
}

function emptyLock(): RemoteSkillLock {
  return { version: 1, entries: {} };
}

export function buildSkillsAddArgs(spec: RemoteSkillSpec): string[] {
  const args = ["skills", "add", spec.source];
  for (const skill of spec.skills) args.push("--skill", skill);
  args.push(
    "--agent",
    spec.agent || DEFAULT_AGENT,
    "--copy",
    "--yes",
    "--quiet",
    "--no-config",
    "--no-gitignore",
  );
  return args;
}

function quoteWindowsArg(value: string): string {
  if (value === "") return '""';
  if (/^[A-Za-z0-9_@:/.=,+-]+$/.test(value)) return value;
  return `"${value.replace(/%/g, "%%").replace(/"/g, '""')}"`;
}

function spawnSkillCommand(
  command: string,
  args: string[],
  cwd: string,
): ReturnType<typeof spawn> {
  const options: SpawnOptions = {
    cwd,
    shell: false,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, npm_config_yes: "true" },
  };
  if (process.platform !== "win32") return spawn(command, args, options);
  const shellCommand = [command, ...args.map(quoteWindowsArg)].join(" ");
  return spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", shellCommand], options);
}

export const defaultSkillCommandRunner: SkillCommandRunner = ({
  command,
  args,
  cwd,
  timeoutMs,
}) =>
  new Promise((resolveCommand, rejectCommand) => {
    const child = spawnSkillCommand(command, args, cwd);
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGTERM");
      rejectCommand(
        new Error(`Timed out after ${timeoutMs}ms while running ${command} ${args.join(" ")}`),
      );
    }, timeoutMs);

    child.stdout?.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr?.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      rejectCommand(new Error(`Failed to run ${command}: ${error.message}`));
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) {
        resolveCommand({ stdout, stderr });
        return;
      }
      const details = stderr.trim() || stdout.trim() || `exit code ${code}`;
      rejectCommand(
        new Error(`${command} ${args.join(" ")} failed: ${details}`),
      );
    });
  });

function hashSpec(spec: RemoteSkillSpec): string {
  const normalized = {
    source: spec.source,
    skills: [...spec.skills].sort(),
    agent: spec.agent || DEFAULT_AGENT,
  };
  return createHash("sha256")
    .update(JSON.stringify(normalized))
    .digest("hex")
    .slice(0, 16);
}

function readLock(lockPath: string): RemoteSkillLock {
  if (!existsSync(lockPath)) return emptyLock();
  try {
    const parsed = JSON.parse(readFileSync(lockPath, "utf8")) as Partial<RemoteSkillLock>;
    if (parsed?.version !== 1 || !parsed.entries || typeof parsed.entries !== "object")
      return emptyLock();
    return { version: 1, entries: parsed.entries };
  } catch {
    return emptyLock();
  }
}

function writeLock(lockPath: string, lock: RemoteSkillLock): void {
  mkdirSync(dirname(lockPath), { recursive: true });
  writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`, "utf8");
}

function hasSkillMd(dir: string): boolean {
  return existsSync(join(dir, "SKILL.md"));
}

function findSkillDirs(root: string): string[] {
  const found: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const abs = join(dir, name);
      if (!statSync(abs).isDirectory()) continue;
      if (hasSkillMd(abs)) found.push(abs);
      else walk(abs);
    }
  };
  walk(root);
  return found;
}

function commandName(): string {
  return process.platform === "win32" ? "npx.cmd" : "npx";
}

function defaultLogger(message: string): void {
  logger.info(`[remote-skills] ${message}`);
}

/**
 * Install every remote skill declared by a team into <teamRoot>/skills so the
 * regular importSeed() flow can load them into the catalog.
 */
export async function installTeamRemoteSkills(
  team: TeamSpec,
  options: InstallRemoteSkillsOptions = {},
): Promise<RemoteSkillInstallResult> {
  const specs = team.remoteSkills ?? [];
  if (specs.length === 0) return { installed: [], skipped: true };
  if (["1", "true", "yes"].includes((process.env[SKIP_INSTALL_ENV] ?? "").toLowerCase())) {
    (options.logger ?? defaultLogger)(`skipped via ${SKIP_INSTALL_ENV}`);
    return { installed: [], skipped: true };
  }
  if (!team.root) throw new Error(`Team "${team.id}" has no pack root; cannot install remote skills`);

  const root = resolve(team.root);
  const skillsDir = join(root, "skills");
  const lockPath = join(root, LOCK_FILE);
  const lock = readLock(lockPath);
  const runner = options.runner ?? defaultSkillCommandRunner;
  const logger = options.logger ?? defaultLogger;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const hashes = specs.map(hashSpec);
  const canSkip =
    hashes.length > 0 &&
    hashes.every((hash) => {
      const entry = lock.entries[hash];
      return (
        entry &&
        entry.skills.length > 0 &&
        entry.skills.every((name) => hasSkillMd(join(skillsDir, name)))
      );
    });

  if (canSkip) {
    const current = new Set(hashes);
    const installed = [
      ...new Set(
        Object.entries(lock.entries)
          .filter(([hash]) => current.has(hash))
          .flatMap(([, entry]) => entry.skills),
      ),
    ];
    logger(`skipped; ${installed.length} skill(s) already installed`);
    return { installed, skipped: true };
  }

  const stagingRoot = mkdtempSync(join(root, STAGING_PREFIX));
  const nextEntries: Record<string, RemoteSkillLockEntry> = {};
  const installed: string[] = [];
  try {
    mkdirSync(skillsDir, { recursive: true });
    for (const [index, spec] of specs.entries()) {
      const hash = hashes[index]!;
      const stageDir = join(stagingRoot, hash);
      mkdirSync(stageDir, { recursive: true });
      logger(`installing ${spec.skills.join(", ")} from ${spec.source}`);
      try {
        await runner({
          command: commandName(),
          args: buildSkillsAddArgs(spec),
          cwd: stageDir,
          timeoutMs,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`Failed to install remote skills for team "${team.id}": ${message}`);
      }

      const stagedDirs = findSkillDirs(stageDir);
      if (stagedDirs.length === 0)
        throw new Error(
          `No SKILL.md found after installing "${spec.source}" for team "${team.id}"`,
        );

      const names: string[] = [];
      for (const stagedDir of stagedDirs) {
        const content = readFileSync(join(stagedDir, "SKILL.md"), "utf8");
        const { name } = parseSkillFrontmatter(content);
        cpSync(stagedDir, join(skillsDir, name), {
          recursive: true,
          force: true,
          dereference: true,
        });
        names.push(name);
        if (!installed.includes(name)) installed.push(name);
      }
      nextEntries[hash] = {
        hash,
        source: spec.source,
        agent: spec.agent || DEFAULT_AGENT,
        skills: names,
      };
    }

    for (const [hash, entry] of Object.entries(lock.entries)) {
      if (hashes.includes(hash)) continue;
      for (const name of entry.skills) {
        if (installed.includes(name)) continue;
        rmSync(join(skillsDir, name), { recursive: true, force: true });
      }
    }

    writeLock(lockPath, { version: 1, entries: nextEntries });
    logger(`installed ${installed.length} skill(s) into ${skillsDir}`);
    return { installed, skipped: false };
  } finally {
    rmSync(stagingRoot, { recursive: true, force: true });
  }
}
