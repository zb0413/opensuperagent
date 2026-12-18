import {
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
} from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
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

export interface WorkspaceTreeNode {
  /** Workspace-relative path using forward slashes ("" for the virtual root). */
  path: string;
  /** Display name of the file or directory. */
  name: string;
  type: "dir" | "file";
  children: WorkspaceTreeNode[];
}

export interface WorkspaceTreeView {
  taskId: string;
  roots: WorkspaceTreeNode[];
  truncated: boolean;
  message: string | null;
}

/** Runtime/build directories that are never work products. */
const TREE_SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  ".cache",
  ".opensuperagent",
  "coverage",
  "dist",
  "build",
]);
const MAX_TREE_FILES = 500;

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
  const output = runGit(root, ["status", "--porcelain", "-z", "--untracked-files=all"]);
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

function treeNodeComparator(a: WorkspaceTreeNode, b: WorkspaceTreeNode): number {
  if (a.type !== b.type) return a.type === "dir" ? -1 : 1;
  return a.name.localeCompare(b.name);
}

export function workspaceTree(task: Task): WorkspaceTreeView {
  const empty: WorkspaceTreeView = {
    taskId: task.id,
    roots: [],
    truncated: false,
    message: "missing",
  };
  if (!existsSync(task.workspacePath)) return empty;

  let root: string;
  try {
    root = workspaceRoot(task);
  } catch {
    return empty;
  }

  const virtualRoot: WorkspaceTreeNode = {
    path: "",
    name: "",
    type: "dir",
    children: [],
  };
  let fileCount = 0;
  let truncated = false;

  const walk = (dir: string, parent: WorkspaceTreeNode): void => {
    let entries: string[];
    try {
      entries = readdirSync(dir).sort();
    } catch {
      return;
    }
    for (const name of entries) {
      if (fileCount >= MAX_TREE_FILES) {
        truncated = true;
        return;
      }
      const absolute = join(dir, name);
      let stat;
      try {
        stat = lstatSync(absolute);
      } catch {
        continue;
      }
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) {
        if (TREE_SKIP_DIRS.has(name) || name.startsWith(".")) continue;
        const path = gitPath(root, absolute);
        const node: WorkspaceTreeNode = {
          path,
          name,
          type: "dir",
          children: [],
        };
        parent.children.push(node);
        walk(absolute, node);
        continue;
      }
      if (!stat.isFile()) continue;
      fileCount += 1;
      parent.children.push({
        path: gitPath(root, absolute),
        name,
        type: "file",
        children: [],
      });
    }
  };
  walk(root, virtualRoot);

  const pruneAndSort = (node: WorkspaceTreeNode): boolean => {
    node.children = node.children.filter((child) =>
      child.type === "file" || pruneAndSort(child),
    );
    node.children.sort(treeNodeComparator);
    return node.children.length > 0;
  };
  pruneAndSort(virtualRoot);

  return {
    taskId: task.id,
    roots: virtualRoot.children,
    truncated,
    message: null,
  };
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
