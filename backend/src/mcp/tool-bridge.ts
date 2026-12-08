import { MCP_SERVER_NAME_PATTERN } from "./schema.js";

export const MCP_TOOL_PREFIX = "mcp__";

/** A discovered MCP tool, normalized to a model-facing namespace. */
export interface McpToolDescriptor {
  server: string;
  name: string;
  exposedName: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

export interface RawMcpTool {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

function sanitize(tool: string): string {
  const cleaned = tool.replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "");
  return cleaned || "tool";
}

export function isMcpToolName(name: string): boolean {
  return name.startsWith(MCP_TOOL_PREFIX);
}

export function parseMcpToolName(
  name: string,
): { server: string; tool: string } | undefined {
  if (!isMcpToolName(name)) return undefined;
  const match = /^mcp__([A-Za-z0-9_-]+)__(.+)$/.exec(name);
  if (!match) return undefined;
  return { server: match[1]!, tool: match[2]! };
}

/** Build a stable, unique, collision-free model-facing name for each tool. */
export function buildMcpToolDescriptors(
  server: string,
  tools: readonly RawMcpTool[],
): McpToolDescriptor[] {
  if (!MCP_SERVER_NAME_PATTERN.test(server))
    throw new Error(`Invalid MCP server name for tool namespace: ${server}`);
  const used = new Set<string>();
  const result: McpToolDescriptor[] = [];
  for (const tool of tools) {
    if (!tool || typeof tool.name !== "string" || !tool.name) continue;
    const base = `${MCP_TOOL_PREFIX}${server}__${sanitize(tool.name)}`;
    let exposedName = base;
    let suffix = 2;
    while (used.has(exposedName)) exposedName = `${base}_${suffix++}`;
    used.add(exposedName);
    result.push({
      server,
      name: tool.name,
      exposedName,
      description: tool.description,
      inputSchema: tool.inputSchema ?? { type: "object", properties: {} },
    });
  }
  return result;
}
