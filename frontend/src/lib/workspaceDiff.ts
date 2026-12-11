export type DiffLineKind = "meta" | "hunk" | "add" | "remove" | "context";

export interface DiffLine {
  kind: DiffLineKind;
  text: string;
  oldLine?: number;
  newLine?: number;
}

export interface ParsedDiff {
  lines: DiffLine[];
  additions: number;
  deletions: number;
  isDiff: boolean;
}

interface ParsedUnifiedDiff {
  lines: DiffLine[];
  additions: number;
  deletions: number;
}

function splitLines(content: string): string[] {
  const lines = content.split("\n");
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

function plainLines(content: string): DiffLine[] {
  return splitLines(content).map((text, index) => ({
    kind: "context" as const,
    text,
    oldLine: index + 1,
    newLine: index + 1,
  }));
}

function isMetaLine(text: string): boolean {
  return (
    text.startsWith("diff --git ") ||
    text.startsWith("index ") ||
    text.startsWith("--- ") ||
    text.startsWith("+++ ") ||
    text.startsWith("new file mode ") ||
    text.startsWith("deleted file mode ") ||
    text.startsWith("similarity index ") ||
    text.startsWith("dissimilarity index ") ||
    text.startsWith("rename from ") ||
    text.startsWith("rename to ") ||
    text.startsWith("Binary files ") ||
    text.startsWith("\\")
  );
}

function parseUnifiedDiff(content: string): ParsedUnifiedDiff | null {
  const raw = splitLines(content);
  if (!raw.some((line) => line.startsWith("@@") || line.startsWith("diff --git "))) return null;

  const lines: DiffLine[] = [];
  let additions = 0;
  let deletions = 0;
  let oldLine = 0;
  let newLine = 0;

  for (const text of raw) {
    if (text.startsWith("@@")) {
      const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
      oldLine = match ? Number(match[1]) : 0;
      newLine = match ? Number(match[2]) : 0;
      lines.push({ kind: "hunk", text });
      continue;
    }
    if (isMetaLine(text)) {
      lines.push({ kind: "meta", text });
      continue;
    }
    if (text.startsWith("+")) {
      lines.push({ kind: "add", text: text.slice(1), newLine: newLine++ });
      additions += 1;
      continue;
    }
    if (text.startsWith("-")) {
      lines.push({ kind: "remove", text: text.slice(1), oldLine: oldLine++ });
      deletions += 1;
      continue;
    }
    if (text.startsWith(" ")) {
      lines.push({
        kind: "context",
        text: text.slice(1),
        oldLine: oldLine++,
        newLine: newLine++,
      });
      continue;
    }
    lines.push({ kind: "meta", text });
  }

  return { lines, additions, deletions };
}

function syntheticNewFile(path: string, content: string): ParsedDiff {
  const raw = splitLines(content);
  const lines: DiffLine[] = [
    { kind: "meta", text: "--- /dev/null" },
    { kind: "meta", text: `+++ b/${path}` },
    { kind: "hunk", text: `@@ -0,0 +1,${raw.length} @@` },
  ];
  raw.forEach((text, index) =>
    lines.push({ kind: "add", text, newLine: index + 1 }),
  );
  return { lines, additions: raw.length, deletions: 0, isDiff: true };
}

export function parseWorkspaceDiff(
  content: string,
  options: { path: string; status: string | null; kind: "change" | "artifact" },
): ParsedDiff {
  if (options.kind === "artifact") {
    return { lines: plainLines(content), additions: 0, deletions: 0, isDiff: false };
  }

  const unified = parseUnifiedDiff(content);
  if (unified) return { ...unified, isDiff: true };

  const isNew = options.status?.includes("?") || options.status?.trim().startsWith("A");
  if (isNew && content) return syntheticNewFile(options.path, content);

  return { lines: plainLines(content), additions: 0, deletions: 0, isDiff: false };
}
