import {
  closeSync,
  openSync,
  readSync,
  readdirSync,
  statSync,
} from "node:fs";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Dirent } from "node:fs";
import type { DataPaths } from "../paths.js";

/** Bounded snapshot of the workspace files the Router may use as routing evidence. */
export interface WorkspaceEvidence {
  root: string;
  source: "user" | "default";
  files: string[];
  keyDocuments: Array<{ path: string; content: string }>;
  truncated: boolean;
}

const MAX_SCAN_DEPTH = 3;
const MAX_FILES = 200;
const MAX_FILE_LIST_CHARS = 8_000;
const MAX_KEY_DOCUMENTS = 4;
const MAX_DOC_BYTES = 16_000;
const MAX_EVIDENCE_BYTES = 32_000;

const SKIP_DIR_NAMES = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "coverage",
  "__pycache__",
  ".venv",
]);

const TEXT_EXTENSIONS = new Set([
  ".md",
  ".txt",
  ".json",
  ".yaml",
  ".yml",
  ".toml",
  ".ini",
  ".cfg",
  ".csv",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".py",
  ".html",
  ".css",
]);

const KEY_DOCUMENT_PATHS = [
  "docs/requirements.md",
  "requirements.md",
  "CONTEXT.md",
  "docs/development-tasks.md",
  "README.md",
  "AGENTS.md",
];

function isWithin(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function isDirectory(candidate: string): boolean {
  try {
    return statSync(candidate).isDirectory();
  } catch {
    return false;
  }
}

function resolveRoot(
  paths: DataPaths,
  workingDir?: string | null,
  taskId?: string | null,
): { root: string; source: WorkspaceEvidence["source"] } {
  const requested = workingDir?.trim();
  if (requested) {
    const userRoot = resolve(requested);
    if (isDirectory(userRoot)) return { root: userRoot, source: "user" };
  }
  const trimmedTaskId = taskId?.trim();
  if (trimmedTaskId)
    return { root: resolve(paths.workspace(trimmedTaskId)), source: "default" };
  return { root: resolve(paths.workspaces), source: "default" };
}

function scanFiles(root: string): { files: string[]; truncated: boolean } {
  const files: string[] = [];
  if (!isDirectory(root)) return { files, truncated: false };

  let truncated = false;
  let pathChars = 0;
  const stack: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];
  while (stack.length > 0 && !truncated) {
    const { dir, depth } = stack.pop()!;
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (SKIP_DIR_NAMES.has(entry.name)) continue;
      const absolute = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth + 1 <= MAX_SCAN_DEPTH)
          stack.push({ dir: absolute, depth: depth + 1 });
        continue;
      }
      if (!entry.isFile()) continue;
      const file = relative(root, absolute).split(sep).join("/");
      if (files.length >= MAX_FILES || pathChars + file.length > MAX_FILE_LIST_CHARS) {
        truncated = true;
        break;
      }
      files.push(file);
      pathChars += file.length;
    }
  }
  files.sort((a, b) => a.localeCompare(b));
  return { files, truncated };
}

function readHead(path: string, limit: number): string | null {
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch {
    return null;
  }
  try {
    const buffer = Buffer.alloc(limit);
    const bytes = readSync(fd, buffer, 0, limit, 0);
    const content = buffer.subarray(0, bytes).toString("utf8");
    return content.includes("\0") ? null : content;
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

function readKeyDocuments(
  root: string,
  files: string[],
): WorkspaceEvidence["keyDocuments"] {
  const lowered = files.map((file) => file.toLowerCase());
  const candidates: string[] = [];
  for (const key of KEY_DOCUMENT_PATHS) {
    const suffix = `/${key.toLowerCase()}`;
    const matches = files.filter(
      (_, index) =>
        lowered[index] === key.toLowerCase() || lowered[index]!.endsWith(suffix),
    );
    matches.sort((a, b) => a.length - b.length);
    if (matches[0] && !candidates.includes(matches[0])) candidates.push(matches[0]);
  }
  for (const file of files) {
    if (candidates.length >= MAX_KEY_DOCUMENTS) break;
    if (candidates.includes(file)) continue;
    if (TEXT_EXTENSIONS.has(extname(file).toLowerCase())) candidates.push(file);
  }

  const documents: WorkspaceEvidence["keyDocuments"] = [];
  let budget = MAX_EVIDENCE_BYTES;
  for (const file of candidates.slice(0, MAX_KEY_DOCUMENTS)) {
    if (budget <= 0) break;
    const absolute = resolve(root, file);
    if (!isWithin(root, absolute)) continue;
    const limit = Math.min(MAX_DOC_BYTES, budget);
    const head = readHead(absolute, limit);
    if (head === null) continue;
    let size = 0;
    try {
      size = statSync(absolute).size;
    } catch {
      // Keep the bytes we could read; size is only used for the truncation hint.
    }
    const truncatedDocument = size > limit;
    documents.push({
      path: file,
      content: truncatedDocument ? `${head}\n...[truncated]` : head,
    });
    budget -= Buffer.byteLength(head, "utf8");
  }
  return documents;
}

/**
 * Build a bounded workspace snapshot. User-supplied directories win; otherwise
 * evidence is scoped to the current task so goals cannot read each other's context.
 * Missing or unreadable directories degrade to empty evidence.
 */
export function buildWorkspaceEvidence(
  paths: DataPaths,
  workingDir?: string | null,
  taskId?: string | null,
): WorkspaceEvidence {
  const { root, source } = resolveRoot(paths, workingDir, taskId);
  const { files, truncated } = scanFiles(root);
  return { root, source, files, keyDocuments: readKeyDocuments(root, files), truncated };
}

/** Render the snapshot for the Router LLM without leaking binary or oversized payloads. */
export function formatWorkspaceEvidence(evidence: WorkspaceEvidence): string {
  const files =
    evidence.files.length === 0
      ? "(no files found)"
      : evidence.files.map((file) => `- ${file}`).join("\n");
  const documents = evidence.keyDocuments
    .map((doc) => `--- ${doc.path} ---\n${doc.content}`)
    .join("\n\n");
  const truncation = evidence.truncated ? " (file list truncated)" : "";
  return [
    `Workspace evidence (source=${evidence.source}, root=${JSON.stringify(evidence.root)}):`,
    `Files (${evidence.files.length})${truncation}:\n${files}`,
    ...(documents ? [`Key documents:\n${documents}`] : []),
  ].join("\n");
}
