import {
  createBashToolDefinition,
  createEditToolDefinition,
  createPowerShellToolDefinition,
  createReadToolDefinition,
  createWriteToolDefinition,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { AgentOsOperations } from "./operations.js";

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
      (process.platform === "win32"
        ? createPowerShellToolDefinition(cwd, { operations: operations.bash })
        : createBashToolDefinition(cwd, { operations: operations.bash })) as ToolDefinition,
    );
  }
  return tools;
}
