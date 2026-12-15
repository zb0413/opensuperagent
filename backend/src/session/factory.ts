import type {
  AgentOwner,
  ContextLimitsConfig,
  SandboxConfig,
} from "../config.js";
import type { LlmConfig } from "../llm/types.js";
import type { ModelCatalog } from "../llm/model-catalog.js";
import type { AgentMemoryService } from "../memory/service.js";
import type { McpClientManager } from "../mcp/index.js";
import type { AgentType, WorkerDefinitionSpec } from "../types.js";
import type { FacadeFactory } from "./manager.js";
import {
  createPizzaFacadeFactory,
  ensurePizzaRuntime,
} from "./pizza-agent.js";
import { createPiFacadeFactory, ensurePiRuntime } from "./pi-agent.js";

export interface AgentFactoryDeps {
  store: Parameters<typeof createPizzaFacadeFactory>[0]["store"];
  paths: Parameters<typeof createPizzaFacadeFactory>[0]["paths"];
  routerTools: Parameters<typeof createPizzaFacadeFactory>[0]["routerTools"];
  workerControls: Parameters<typeof createPizzaFacadeFactory>[0]["workerControls"];
  events: Parameters<typeof createPizzaFacadeFactory>[0]["events"];
  resolveModel: (owner: "router" | "worker" | "watchdog", profile?: string) => LlmConfig;
  resolveWorkerDefinition?: (def: WorkerDefinitionSpec) => LlmConfig;
  modelParams?: (owner: "router" | "worker" | "watchdog") => Partial<LlmConfig>;
  /** Internal per-Run model-call budget; Watchdog shares the Router budget. */
  maxCalls?: (owner: AgentOwner, definition?: WorkerDefinitionSpec) => number;
  routerSystemPrompt?: Parameters<typeof createPizzaFacadeFactory>[0]["routerSystemPrompt"];
  redact?: Parameters<typeof createPizzaFacadeFactory>[0]["redact"];
  redactor?: Parameters<typeof createPizzaFacadeFactory>[0]["redactor"];
  memory: AgentMemoryService;
  /** Shared MCP connections; optional so existing/test factories stay unchanged. */
  mcp?: McpClientManager;
  sandbox: SandboxConfig;
  /** Probed model limits shared across agent runtimes. */
  modelCatalog?: ModelCatalog;
  contextLimits?: ContextLimitsConfig;
}

/** Select the agent runtime for a session. Both factories share one DI surface. */
export function createAgentFacadeFactory(
  deps: AgentFactoryDeps,
  defaultAgentType: AgentType,
): FacadeFactory {
  const factories: Record<AgentType, FacadeFactory> = {
    pizza: createPizzaFacadeFactory(deps),
    pi: createPiFacadeFactory(deps),
  };
  return async (input) => {
    const agentType = input.agentType ?? defaultAgentType;
    return factories[agentType](input);
  };
}

export async function ensureAgentRuntime(agentType: AgentType): Promise<void> {
  if (agentType === "pi") await ensurePiRuntime();
  else await ensurePizzaRuntime();
}

export function ensureDefaultRuntime(agentType: AgentType): Promise<void> {
  return ensureAgentRuntime(agentType);
}
