import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";

const DEFAULT_TIMEOUT_MS = 20000;

/**
 * Identity used for every automated commit so git never depends on the
 * machine-level user configuration (containers usually have none).
 */
export const GIT_IDENTITY = [
  "-c",
  "user.name=OpenSuperAgent",
  "-c",
  "user.email=agent@opensuperagent.local",
  "-c",
  "commit.gpgSign=false",
] as const;

export class GitCommandError extends Error {
  constructor(
    readonly cwd: string,
    readonly args: string[],
    readonly stderr: string,
    readonly code: number | null,
  ) {
    const reason = stderr.trim() || `exit code ${code ?? "unknown"}`;
    super(`git ${args.join(" ")} failed in ${cwd}: ${reason}`);
    this.name = "GitCommandError";
  }
}

export interface GitRunOptions {
  timeout?: number;
}

export interface GitRunResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  code: number | null;
}

/** Run git with an argument array (never a shell string) and capture output. */
export function tryRunGit(
  cwd: string,
  args: string[],
  opts?: GitRunOptions,
): GitRunResult {
  try {
    const stdout = execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: opts?.timeout ?? DEFAULT_TIMEOUT_MS,
    });
    return { ok: true, stdout, stderr: "", code: 0 };
  } catch (error) {
    const err = error as {
      stderr?: string | Buffer;
      stdout?: string | Buffer;
      status?: number | null;
      message?: string;
    };
    const stderr = err.stderr ? String(err.stderr) : (err.message ?? "");
    return {
      ok: false,
      stdout: err.stdout ? String(err.stdout) : "",
      stderr,
      code: typeof err.status === "number" ? err.status : null,
    };
  }
}

/** Run git and throw a {@link GitCommandError} when the command fails. */
export function runGit(cwd: string, args: string[], opts?: GitRunOptions): string {
  const result = tryRunGit(cwd, args, opts);
  if (!result.ok) {
    throw new GitCommandError(cwd, args, result.stderr, result.code);
  }
  return result.stdout;
}

function normalizePath(value: string): string {
  const resolved = resolve(value);
  try {
    return realpathSync.native(resolved);
  } catch {
    return resolved;
  }
}

/** Compare two paths, tolerating Windows casing and symlinked aliases. */
export function samePath(left: string, right: string): boolean {
  const a = normalizePath(left);
  const b = normalizePath(right);
  if (a === b) return true;
  return process.platform === "win32" && a.toLowerCase() === b.toLowerCase();
}

/** Root of the repository owning `dir`, or null when `dir` is not in a repo. */
export function repositoryRoot(dir: string): string | null {
  const result = tryRunGit(dir, ["rev-parse", "--show-toplevel"]);
  if (!result.ok) return null;
  const top = result.stdout.trim();
  return top ? resolve(top) : null;
}

/** True when `dir` itself is the root of a git repository. */
export function isRepositoryRoot(dir: string): boolean {
  const top = repositoryRoot(dir);
  return !!top && samePath(top, dir);
}

/** True when the repository has at least one commit (a resolvable HEAD). */
export function hasCommits(dir: string): boolean {
  return tryRunGit(dir, ["rev-parse", "--verify", "HEAD"]).ok;
}

/** Checked-out branch name, or null for a detached HEAD. */
export function currentBranch(dir: string): string | null {
  const result = tryRunGit(dir, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (!result.ok) return null;
  const name = result.stdout.trim();
  return name && name !== "HEAD" ? name : null;
}

/** True when the working tree has no staged and no unstaged changes. */
export function isClean(dir: string): boolean {
  const result = tryRunGit(dir, ["status", "--porcelain"]);
  return result.ok && result.stdout.trim() === "";
}
