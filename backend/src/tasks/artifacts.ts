import { copyFileSync, lstatSync, mkdirSync, readdirSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import {
  resolveWorkspaceFilePath,
  resolveWorkspaceRoot,
} from "../api/workspace-view.js";
import type { Task } from "../types.js";

/** Directories that hold runtime state or dependencies, never work products. */
const SKIP_DIR_NAMES = new Set([
  ".git",
  "node_modules",
  ".cache",
  ".opensuperagent",
  "coverage",
  "dist",
  "build",
]);
const MAX_ARTIFACT_FILES = 200;
const MAX_ARTIFACT_BYTES = 2 * 1024 * 1024;
const MAX_TOTAL_BYTES = 32 * 1024 * 1024;

export interface ArtifactScan {
  /** Workspace-relative paths using forward slashes. */
  paths: string[];
  /** True when files were omitted because of size/count limits. */
  truncated: boolean;
  totalBytes: number;
}

export interface ArtifactCopy extends ArtifactScan {
  /** Paths actually written to the target workspace. */
  copied: string[];
}

function normalizeRelative(root: string, absolute: string): string {
  return relative(root, absolute).split(sep).join("/");
}

/**
 * Enumerate work products produced inside a task workspace. Declared artifacts
 * are listed first so they survive the file cap; runtime directories, symlinks
 * and oversized files are skipped. Paths are always workspace-relative.
 */
export function scanWorkspaceArtifacts(
  workspacePath: string,
  declared: string[] = [],
): ArtifactScan {
  const root = resolveWorkspaceRoot(workspacePath);
  if (!root) return { paths: [], truncated: false, totalBytes: 0 };

  const paths: string[] = [];
  const seen = new Set<string>();
  let totalBytes = 0;
  let truncated = false;

  const addFile = (absolute: string, maxBytes: number): void => {
    if (paths.length >= MAX_ARTIFACT_FILES) {
      truncated = true;
      return;
    }
    const rel = normalizeRelative(root, absolute);
    if (!rel || rel.startsWith("..") || rel.startsWith("/") || seen.has(rel))
      return;
    let size: number;
    try {
      const stat = lstatSync(absolute);
      if (!stat.isFile()) return;
      size = stat.size;
    } catch {
      return;
    }
    if (size > maxBytes || totalBytes + size > MAX_TOTAL_BYTES) {
      truncated = true;
      return;
    }
    seen.add(rel);
    paths.push(rel);
    totalBytes += size;
  };

  for (const candidate of declared) {
    const absolute = resolveWorkspaceFilePath(root, candidate);
    if (absolute) addFile(absolute, MAX_TOTAL_BYTES);
  }

  const walk = (dir: string): void => {
    let entries: string[];
    try {
      entries = readdirSync(dir).sort();
    } catch {
      return;
    }
    for (const name of entries) {
      if (paths.length >= MAX_ARTIFACT_FILES) {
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
        if (SKIP_DIR_NAMES.has(name) || name.startsWith(".")) continue;
        walk(absolute);
        continue;
      }
      if (!stat.isFile()) continue;
      if (stat.size > MAX_ARTIFACT_BYTES) {
        truncated = true;
        continue;
      }
      addFile(absolute, MAX_ARTIFACT_BYTES);
    }
  };
  walk(root);

  return { paths, truncated, totalBytes };
}

/** Copy a source task's work products into an existing target workspace. */
export function copyWorkspaceArtifacts(
  source: Task,
  targetWorkspace: string,
): ArtifactCopy {
  const scan = scanWorkspaceArtifacts(
    source.workspacePath,
    source.result?.artifacts ?? [],
  );
  const root = resolveWorkspaceRoot(source.workspacePath);
  const targetRoot = resolveWorkspaceRoot(targetWorkspace);
  // Inherited worktrees already contain the source files; copying onto itself
  // would be a no-op at best and an error at worst.
  if (!root || !targetRoot || root === targetRoot)
    return { ...scan, copied: [] };

  const copied: string[] = [];
  for (const rel of scan.paths) {
    const from = resolveWorkspaceFilePath(root, rel);
    const to = resolveWorkspaceFilePath(targetRoot, rel);
    if (!from || !to) continue;
    try {
      mkdirSync(dirname(to), { recursive: true });
      copyFileSync(from, to);
      copied.push(rel);
    } catch {
      // A file may disappear between scan and copy; skip it rather than fail the task.
    }
  }
  return { ...scan, copied };
}

/** Prompt fragment that tells a continuation worker to resume from copied files. */
export function renderArtifactManifest(
  paths: string[],
  truncated = false,
): string {
  if (paths.length === 0) return "";
  const lines = paths.slice(0, MAX_ARTIFACT_FILES).map((path) => `- \`${path}\``);
  if (truncated) lines.push("- (additional files were skipped due to size limits)");
  return [
    "## Artifacts carried over from the previous Task",
    "These files were copied into this workspace. Read them and continue from the work already recorded there; do not repeat completed side effects or start over.",
    ...lines,
  ].join("\n");
}
