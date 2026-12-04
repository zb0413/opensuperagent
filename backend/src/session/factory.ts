import type { SandboxConfig } from "../config.js";
import type { LlmConfig } from "../llm/types.js";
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
  routerSystemPrompt?: Parameters<typeof createPizzaFacadeFactory>[0]["routerSystemPrompt"];
  redact?: Parameters<typeof createPizzaFacadeFactory>[0]["redact"];
  sandbox: SandboxConfig;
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
