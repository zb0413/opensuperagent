import type { AppConfig } from "../config.js";
import type { McpServerSpec } from "../types.js";

/** Read-only view of the globally registered MCP servers. */
export interface McpRegistry {
  all(): readonly McpServerSpec[];
  enabled(): readonly McpServerSpec[];
  names(): ReadonlySet<string>;
  get(name: string): McpServerSpec | undefined;
}

export function createMcpRegistry(servers: readonly McpServerSpec[]): McpRegistry {
  const byName = new Map<string, McpServerSpec>();
  for (const server of servers) byName.set(server.name, server);
  const active = servers.filter((server) => server.enabled);
  const activeNames = new Set(active.map((server) => server.name));
  return {
    all: () => servers,
    enabled: () => active,
    names: () => activeNames,
    get: (name) => byName.get(name),
  };
}

export function registryFromConfig(config: AppConfig): McpRegistry {
  return createMcpRegistry(config.mcpServers);
}
