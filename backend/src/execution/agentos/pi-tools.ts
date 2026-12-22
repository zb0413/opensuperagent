import {
  createBashToolDefinition,
  createEditToolDefinition,
  createReadToolDefinition,
  createWriteToolDefinition,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { AgentOsOperations } from "./operations.js";

/**
 * Build Pi tool definitions that execute inside the AgentOS Linux VM.
 * `cwd` must be the VM workspace path (e.g. /workspace), never a host path:
 * the VM always runs a bash shell regardless of the host OS.
 */
export function createAgentOsPiTools(input: {
  cwd: string;
  operations: AgentOsOperations;
  allowShell: boolean;
}): ToolDefinition[] {
  const { cwd, operations, allowShell } = input;
  const tools: ToolDefinition[] = [
    createReadToolDefinition(cwd, { operations: operations.read }) as ToolDefinition,
    createWriteToolDefinition(cwd, { operations: operations.write }) as ToolDefinition,
    createEditToolDefinition(cwd, { operations: operations.edit }) as ToolDefinition,
  ];
  if (allowShell) {
    tools.push(
      createBashToolDefinition(cwd, { operations: operations.bash }) as ToolDefinition,
    );
  }
  return tools;
}
