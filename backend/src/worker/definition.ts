import type { WorkerDefinitionSpec } from "../types.js";
import type { BuiltinCommand } from "@tomsun28/pizza";
import { validateDefinitionAgentType } from "../agent-type.js";
import {
  MCP_SERVER_NAME_PATTERN,
  MCP_TOOL_NAME_PATTERN,
} from "../mcp/schema.js";

const workerCommands = [
  "_read", "_write", "_edit", "_skill",
] as const satisfies readonly BuiltinCommand[];

export const NATIVE_WORKER_COMMANDS: ReadonlySet<string> = new Set(workerCommands);

export interface WorkerToolsValidationOptions {
  /** Enabled MCP server names; when supplied, references must exist in it. */
  registeredMcpServers?: ReadonlySet<string>;
}

/** Validate command permissions without rewriting definitions or snapshots. */
/** Validate a definition-level model-call budget (positive integer). */
export function validateWorkerMaxCalls(spec: WorkerDefinitionSpec): void {
  if (spec.max_calls === undefined) return;
  if (!Number.isInteger(spec.max_calls) || spec.max_calls <= 0)
    throw new Error(`Worker ${spec.id}: max_calls must be a positive integer`);
}

export function validateWorkerTools(
  spec: WorkerDefinitionSpec,
  options: WorkerToolsValidationOptions = {},
): asserts spec is WorkerDefinitionSpec & { tools: (typeof workerCommands)[number][] } {
  validateWorkerMaxCalls(spec);
  validateDefinitionAgentType(spec);
  if (!Array.isArray(spec.tools) || !spec.tools.every((name) => typeof name === "string"))
    throw new Error(`Worker ${spec.id}: tools must be an array of allowed CLI commands`);
  const unsupported = spec.tools.filter((name) =>
    !NATIVE_WORKER_COMMANDS.has(name) && !["_submit_result", "submit_result"].includes(name),
  );
  if (unsupported.length)
    throw new Error(
      `Worker ${spec.id}: obsolete or unsupported tools ${unsupported.join(", ")}. CLI is enabled automatically; tools must list _read/_write/_edit/_skill permissions. Update the definition and create a new Task. Background start/stop have no CLI equivalent and are not migrated automatically.`,
    );
  if (spec.tools.includes("_submit_result") || spec.tools.includes("submit_result"))
    throw new Error(`Worker ${spec.id}: remove submit_result from tools; _submit_result is registered automatically`);
  if (new Set(spec.tools).size !== spec.tools.length)
    throw new Error(`Worker ${spec.id}: duplicate CLI commands`);
  if (spec.cli !== undefined && (
    !spec.cli ||
    typeof spec.cli.allowShell !== "boolean" ||
    Object.keys(spec.cli).some((key) => key !== "allowShell")
  )) throw new Error(`Worker ${spec.id}: cli only accepts allowShell; declare underscore commands in tools`);
  validateWorkerMcpReferences(spec, options);
}

function validateWorkerMcpReferences(
  spec: WorkerDefinitionSpec,
  options: WorkerToolsValidationOptions,
): void {
  const refs = spec.mcpServers;
  if (refs === undefined) {
    if (spec.mcpTools !== undefined)
      throw new Error(`Worker ${spec.id}: mcpTools requires mcpServers`);
    return;
  }
  if (!Array.isArray(refs) || !refs.every((name) => typeof name === "string"))
    throw new Error(`Worker ${spec.id}: mcpServers must be an array of server names`);
  const invalid = refs.filter((name) => !MCP_SERVER_NAME_PATTERN.test(name));
  if (invalid.length)
    throw new Error(`Worker ${spec.id}: invalid MCP server names ${invalid.join(", ")}`);
  if (new Set(refs).size !== refs.length)
    throw new Error(`Worker ${spec.id}: duplicate MCP server references`);
  if (options.registeredMcpServers) {
    const unknown = refs.filter((name) => !options.registeredMcpServers!.has(name));
    if (unknown.length)
      throw new Error(
        `Worker ${spec.id}: MCP servers not registered or disabled: ${unknown.join(", ")}`,
      );
  }

  if (spec.mcpTools === undefined) return;
  if (
    typeof spec.mcpTools !== "object" ||
    Array.isArray(spec.mcpTools) ||
    spec.mcpTools === null
  )
    throw new Error(`Worker ${spec.id}: mcpTools must be an object keyed by server name`);
  const refsSet = new Set(refs);
  for (const [server, tools] of Object.entries(spec.mcpTools)) {
    if (!refsSet.has(server))
      throw new Error(`Worker ${spec.id}: mcpTools references unreferenced server ${server}`);
    if (!Array.isArray(tools) || !tools.every((tool) => typeof tool === "string"))
      throw new Error(`Worker ${spec.id}: mcpTools.${server} must be an array of tool names`);
    const badTool = tools.find((tool) => !MCP_TOOL_NAME_PATTERN.test(tool));
    if (badTool)
      throw new Error(`Worker ${spec.id}: invalid MCP tool name ${badTool} for ${server}`);
    if (new Set(tools).size !== tools.length)
      throw new Error(`Worker ${spec.id}: duplicate MCP tool names for ${server}`);
  }
}
