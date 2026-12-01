import { createHash } from "node:crypto";
import { resolve as resolveHostPath } from "node:path";
import type { CliCommandDefinition } from "@tomsun28/pizza/sdk";
import type { SandboxConfig } from "../../config.js";
import type { AgentOsOperations } from "./operations.js";
import type { AgentOsVmHandle } from "./vm.js";

type Params = Record<string, unknown>;

export interface SkillRef {
  name: string;
  description: string;
  filePath: string;
  baseDir: string;
  disableModelInvocation: boolean;
}

type EditEntry =
  | { op: "search"; old: string; new: string }
  | {
      op: "replace" | "insert_before" | "insert_after" | "delete";
      range: string;
      new?: string;
    };

function stringParam(value: unknown, name: string): string {
  if (typeof value !== "string" || !value)
    throw new Error(`Missing ${name}`);
  return value;
}

function numberParam(value: unknown, name: string): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0)
    throw new Error(`${name} must be a non-negative integer`);
  return parsed;
}

function takeValue(args: string[], index: number, flag: string): string {
  const value = args[index + 1];
  if (value === undefined) throw new Error(`${flag} requires a value`);
  return value;
}

function parseRead(args: string[], heredoc?: string): Params {
  void heredoc;
  let path = "";
  let offset: number | undefined;
  let limit: number | undefined;
  let anchors: "line" | "none" = "line";
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--path" || arg === "-p") path = takeValue(args, i++, arg);
    else if (arg === "--offset" || arg === "-o")
      offset = numberParam(takeValue(args, i++, arg), arg);
    else if (arg === "--limit" || arg === "-l")
      limit = numberParam(takeValue(args, i++, arg), arg);
    else if (arg === "--anchors") {
      const value = takeValue(args, i++, arg);
      if (value !== "line" && value !== "none")
        throw new Error("--anchors must be line or none");
      anchors = value;
    } else if (arg === "--raw") anchors = "none";
    else if (!path) path = arg;
    else if (offset === undefined) offset = numberParam(arg, "offset");
    else if (limit === undefined) limit = numberParam(arg, "limit");
  }
  return { path, offset, limit, anchors };
}

function parseWrite(args: string[], heredoc?: string): Params {
  let path = "";
  let content = heredoc;
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--path" || arg === "-p") path = takeValue(args, i++, arg);
    else if (arg === "--content" || arg === "-c") content = takeValue(args, i++, arg);
    else if (!path) path = arg;
    else positional.push(arg);
  }
  if (content === undefined) content = positional.join(" ");
  return { path, content };
}

function parseEdit(args: string[], heredoc?: string): Params {
  void heredoc;
  let path = "";
  let editsJson: string | undefined;
  let op: string | undefined;
  let range: string | undefined;
  let oldText: string | undefined;
  let newText: string | undefined;
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--path" || arg === "-p") path = takeValue(args, i++, arg);
    else if (arg === "--edits" || arg === "-e") editsJson = takeValue(args, i++, arg);
    else if (arg === "--op") op = takeValue(args, i++, arg);
    else if (arg === "--range" || arg === "-r") range = takeValue(args, i++, arg);
    else if (arg === "--old" || arg === "-o") oldText = takeValue(args, i++, arg);
    else if (arg === "--new" || arg === "-n") newText = takeValue(args, i++, arg);
    else if (!path) path = arg;
    else positional.push(arg);
  }

  let edits: EditEntry[] = [];
  if (editsJson !== undefined) {
    const parsed: unknown = JSON.parse(editsJson);
    if (!Array.isArray(parsed)) throw new Error("--edits must be a JSON array");
    edits = parsed.map((entry) => parseEditEntry(entry));
  } else if (op === "search" || positional[0] === "search") {
    edits = [
      {
        op: "search",
        old: oldText ?? positional[1] ?? "",
        new: newText ?? positional.slice(2).join(" "),
      },
    ];
  } else if (op !== undefined || range !== undefined) {
    const editOp = parseEditOp(op ?? "replace");
    if (editOp === "search") throw new Error("search edits require --old");
    edits = [
      {
        op: editOp,
        range: range ?? positional[0] ?? "",
        new: newText ?? positional.slice(1).join(" "),
      },
    ];
  }
  return { path, edits };
}

function parseEditOp(value: string): EditEntry["op"] {
  if (
    value === "search" ||
    value === "replace" ||
    value === "insert_before" ||
    value === "insert_after" ||
    value === "delete"
  )
    return value;
  throw new Error(`Unknown edit op: ${value}`);
}

function parseEditEntry(value: unknown): EditEntry {
  if (!value || typeof value !== "object") throw new Error("Invalid edit entry");
  const entry = value as Params;
  const op = parseEditOp(String(entry.op ?? ""));
  if (op === "search")
    return { op, old: String(entry.old ?? ""), new: String(entry.new ?? "") };
  return {
    op,
    range: String(entry.range ?? ""),
    new: entry.new === undefined ? undefined : String(entry.new),
  };
}

function parseSkill(args: string[], heredoc?: string): Params {
  void heredoc;
  let name: string | undefined;
  let file: string | undefined;
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--name" || arg === "-n") name = takeValue(args, i++, arg);
    else if (arg === "--file" || arg === "-f") file = takeValue(args, i++, arg);
    else positional.push(arg);
  }
  let action = positional[0];
  if (!action && name) action = "load";
  if (action === "load" && name === undefined) name = positional[1];
  if (action === "read") {
    if (name === undefined) name = positional[1];
    if (file === undefined) file = positional[2];
  }
  return { action, name, file };
}

function hashLine(line: string): string {
  return createHash("sha256").update(line).digest("hex").slice(0, 2);
}

function formatRead(
  text: string,
  offset: number,
  limit: number | undefined,
  anchors: "line" | "none",
): string {
  const lines = text.split("\n");
  const start = Math.max(0, offset - 1);
  const end = limit === undefined ? lines.length : Math.min(lines.length, start + limit);
  const selected = lines.slice(start, end);
  if (anchors === "none") return selected.join("\n");
  return selected
    .map((line, index) => `${start + index + 1}#${hashLine(line)} | ${line}`)
    .join("\n");
}

function parseRange(range: string): { start: number; end: number } {
  const match =
    /^(\d+)(?:#[0-9a-fA-F]+)?(?:\.\.(\d+)(?:#[0-9a-fA-F]+)?)?$/.exec(range.trim());
  if (!match) throw new Error(`Invalid edit range: ${range}`);
  const start = Number(match[1]);
  const end = match[2] ? Number(match[2]) : start;
  if (start < 1 || end < start) throw new Error(`Invalid edit range: ${range}`);
  return { start, end };
}

function applyEdits(text: string, edits: EditEntry[]): string {
  let lines = text.split("\n");
  let current = text;
  for (const edit of edits) {
    if (edit.op === "search") {
      if (!edit.old) throw new Error("search edit requires --old");
      const parts = current.split(edit.old);
      if (parts.length !== 2)
        throw new Error(`search text must match exactly once (found ${parts.length - 1})`);
      current = parts[0]! + edit.new + parts[1]!;
      lines = current.split("\n");
      continue;
    }
    const { start, end } = parseRange(edit.range);
    const from = start - 1;
    const to = end;
    if (edit.op === "replace") {
      if (edit.new === undefined) throw new Error("replace edit requires --new");
      lines.splice(from, to - from, ...edit.new.split("\n"));
    } else if (edit.op === "insert_before") {
      if (edit.new === undefined) throw new Error("insert_before edit requires --new");
      lines.splice(from, 0, ...edit.new.split("\n"));
    } else if (edit.op === "insert_after") {
      if (edit.new === undefined) throw new Error("insert_after edit requires --new");
      lines.splice(to, 0, ...edit.new.split("\n"));
    } else {
      lines.splice(from, to - from);
    }
    current = lines.join("\n");
  }
  return current;
}

async function readText(
  operations: AgentOsOperations,
  handle: AgentOsVmHandle,
  path: string,
  allowSkills: boolean,
): Promise<string> {
  const target = handle.resolver.resolve(path, { allowSkills });
  return (await operations.read.readFile(target)).toString("utf8");
}

export function createAgentOsCliCommands(input: {
  operations: AgentOsOperations;
  handle: AgentOsVmHandle;
  config: SandboxConfig;
  skills: SkillRef[];
}): CliCommandDefinition<Params>[] {
  void input.config;
  const { operations, handle, skills } = input;

  const readCommand: CliCommandDefinition<Params> = {
    name: "_osa_read",
    description: "Read a file from the AgentOS VM workspace.",
    parseArguments: parseRead,
    async execute(_toolCallId, value) {
      const parsed = (value ?? {}) as Params;
      const path = stringParam(parsed.path, "path");
      const text = await readText(operations, handle, path, true);
      const content = formatRead(
        text,
        numberParam(parsed.offset, "offset") ?? 1,
        numberParam(parsed.limit, "limit"),
        parsed.anchors === "none" ? "none" : "line",
      );
      return { content: [{ type: "text", text: content }], details: undefined };
    },
  };

  const writeCommand: CliCommandDefinition<Params> = {
    name: "_osa_write",
    description: "Write a file in the AgentOS VM workspace.",
    parseArguments: parseWrite,
    async execute(_toolCallId, value) {
      const parsed = (value ?? {}) as Params;
      const path = stringParam(parsed.path, "path");
      const content = stringParam(parsed.content, "content");
      await operations.write.writeFile(path, content);
      return {
        content: [{ type: "text", text: `Wrote ${path}` }],
        details: { result: { ok: true } },
      };
    },
  };

  const editCommand: CliCommandDefinition<Params> = {
    name: "_osa_edit",
    description: "Edit a file in the AgentOS VM workspace.",
    parseArguments: parseEdit,
    async execute(_toolCallId, value) {
      const parsed = (value ?? {}) as Params;
      const path = stringParam(parsed.path, "path");
      const edits = parsed.edits;
      if (!Array.isArray(edits) || edits.length === 0)
        throw new Error("edits are required");
      const original = await readText(operations, handle, path, false);
      const updated = applyEdits(original, edits as EditEntry[]);
      await operations.write.writeFile(path, updated);
      return {
        content: [{ type: "text", text: `Edited ${path}` }],
        details: {
          result: { ok: true },
          diff: `--- ${path}\n+++ ${path}\n+${updated}`,
        },
      };
    },
  };

  const skillCommand: CliCommandDefinition<Params> = {
    name: "_osa_skill",
    description: "List, load, or read Agent Skills from the VM skill mount.",
    parseArguments: parseSkill,
    async execute(_toolCallId, value) {
      const parsed = (value ?? {}) as Params;
      const action = stringParam(parsed.action, "action");
      if (action === "list") {
        const text = skills
          .map((skill) => `- ${skill.name}: ${skill.description}`)
          .join("\n");
        return { content: [{ type: "text", text: text || "(no skills)" }], details: undefined };
      }
      const name = stringParam(parsed.name, "name");
      const skill = skills.find((entry) => entry.name === name);
      if (!skill) throw new Error(`Skill not found: ${name}`);
      let hostPath: string;
      if (action === "load") hostPath = skill.filePath;
      else if (action === "read") {
        const file = stringParam(parsed.file, "file");
        hostPath = resolveHostPath(skill.baseDir, file);
      } else throw new Error(`Unknown skill action: ${action}`);
      const vmPath = handle.resolver.resolveHostPath(hostPath, true);
      const text = (await operations.read.readFile(vmPath)).toString("utf8");
      return { content: [{ type: "text", text }], details: undefined };
    },
  };

  return [readCommand, writeCommand, editCommand, skillCommand];
}
