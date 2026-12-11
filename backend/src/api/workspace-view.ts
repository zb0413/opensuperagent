import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { runGit } from "../execution/git.js";
import type { Task } from "../types.js";

export const MAX_FILE_BYTES = 262144;

export interface WorkspaceChangeView {
  path: string;
  status: string;
  isUntracked: boolean;
}

export interface WorkspaceArtifactView {
  path: string;
  displayPath: string;
  exists: boolean;
  size: number | null;
}

export interface WorkspaceSnapshot {
  taskId: string;
  mode: "git" | "plain" | "unavailable";
  changes: WorkspaceChangeView[];
  artifacts: WorkspaceArtifactView[];
  message: string | null;
}

export interface WorkspaceFileView {
  taskId: string;
  path: string;
  kind: "change" | "artifact";
  status: string | null;
  content: string;
  truncated: boolean;
  message: string | null;
}

export class WorkspacePathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkspacePathError";
  }
}

function isWithin(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function workspaceRoot(task: Task): string {
  return realpathSync.native(resolve(task.workspacePath));
}

function resolveWorkspacePath(root: string, candidate: string): string | null {
  const absolute = isAbsolute(candidate) ? resolve(candidate) : resolve(root, candidate);
  if (!isWithin(root, absolute)) return null;
  try {
    const real = realpathSync.native(absolute);
    return isWithin(root, real) ? real : null;
  } catch {
    // Deleted files and dangling paths are still valid change entries.
    return isWithin(root, absolute) ? absolute : null;
  }
}

function gitPath(root: string, absolute: string): string {
  return relative(root, absolute).split(sep).join("/");
}

/** Resolve an artifact path to an absolute file inside the task workspace. */
export function resolveArtifactPath(task: Task, candidate: string): string | null {
  try {
    return resolveWorkspacePath(workspaceRoot(task), candidate);
  } catch {
    return null;
  }
}

/** Real path of a workspace root, or null when it does not exist. */
export function resolveWorkspaceRoot(workspacePath: string): string | null {
  try {
    return realpathSync.native(resolve(workspacePath));
  } catch {
    return null;
  }
}

/** Resolve a candidate path against a workspace root without allowing traversal. */
export function resolveWorkspaceFilePath(
  root: string,
  candidate: string,
): string | null {
  return resolveWorkspacePath(root, candidate);
}

function isGitWorktree(root: string): boolean {
  try {
    const top = runGit(root, ["rev-parse", "--show-toplevel"]).trim();
    return !!top && realpathSync.native(resolve(top)) === root;
  } catch {
    return false;
  }
}

function readChanges(root: string): WorkspaceChangeView[] {
  const output = runGit(root, ["status", "--porcelain", "-z", "--untracked-files=normal"]);
  const parts = output.split("\0").filter(Boolean);
  const changes: WorkspaceChangeView[] = [];
  for (let i = 0; i < parts.length; i += 1) {
    const entry = parts[i]!;
    const status = entry.slice(0, 2);
    let candidate = entry.slice(3);
    if (status.includes("R") || status.includes("C")) {
      candidate = parts[i + 1] ?? candidate;
      i += 1;
    }
    const absolute = resolveWorkspacePath(root, candidate);
    if (!absolute) continue;
    changes.push({
      path: gitPath(root, absolute),
      status: status.trim() || status,
      isUntracked: status.includes("?"),
    });
  }
  return changes;
}

function readArtifacts(root: string, task: Task): WorkspaceArtifactView[] {
  const artifacts = task.result?.artifacts ?? [];
  return artifacts.map((candidate) => {
    const absolute = resolveWorkspacePath(root, candidate);
    const stat = absolute && existsSync(absolute) ? statSync(absolute) : null;
    const isFile = stat?.isFile() ?? false;
    return {
      path: absolute ? gitPath(root, absolute) : candidate,
      displayPath: candidate,
      exists: isFile,
      size: isFile ? stat!.size : null,
    };
  });
}

export function workspaceSnapshot(task: Task): WorkspaceSnapshot {
  const empty: WorkspaceSnapshot = {
    taskId: task.id,
    mode: "unavailable",
    changes: [],
    artifacts: [],
    message: "missing",
  };
  if (!existsSync(task.workspacePath)) return empty;

  let root: string;
  try {
    root = workspaceRoot(task);
  } catch {
    return empty;
  }
  const artifacts = readArtifacts(root, task);
  if (!isGitWorktree(root)) {
    return {
      ...empty,
      mode: "plain",
      artifacts,
      message: "not-git",
    };
  }
  try {
    return {
      taskId: task.id,
      mode: "git",
      changes: readChanges(root),
      artifacts,
      message: null,
    };
  } catch {
    return {
      ...empty,
      mode: "plain",
      artifacts,
      message: "git-error",
    };
  }
}

export function workspaceFile(
  task: Task,
  candidate: string,
  kind: "change" | "artifact",
  status: string | null = null,
): WorkspaceFileView {
  const base: WorkspaceFileView = {
    taskId: task.id,
    path: candidate,
    kind,
    status,
    content: "",
    truncated: false,
    message: null,
  };
  if (!existsSync(task.workspacePath))
    return { ...base, message: "missing" };

  let root: string;
  let absolute: string | null;
  try {
    root = workspaceRoot(task);
    absolute = resolveWorkspacePath(root, candidate);
  } catch {
    return { ...base, message: "missing" };
  }
  if (!absolute) throw new WorkspacePathError("Path escapes task workspace");

  if (kind === "change" && !status?.includes("?")) {
    try {
      const diff = runGit(root, ["diff", "--", gitPath(root, absolute)]);
      if (diff.trim())
        return { ...base, content: diff, path: gitPath(root, absolute) };
    } catch {
      // A workspace may stop being a git repository between snapshot and read.
    }
  }

  if (!existsSync(absolute) || !statSync(absolute).isFile())
    return { ...base, message: "missing" };

  const buffer = readFileSync(absolute);
  return {
    ...base,
    path: gitPath(root, absolute),
    content: buffer.subarray(0, MAX_FILE_BYTES).toString("utf8"),
    truncated: buffer.length > MAX_FILE_BYTES,
  };
}
