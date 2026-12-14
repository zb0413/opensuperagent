import {
  defineTool,
  type ExtensionFactory,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { AgentMemoryService } from "./service.js";
import {
  MEMORY_CHAT_TOOLS,
  MEMORY_TOOL_GUIDELINES,
  executeMemoryTool,
} from "./tools.js";

export interface MemoryExtensionOptions {
  service: AgentMemoryService;
  workspaceKey: string;
  sessionId: string;
  getRunId: () => string;
  guardTool: (tool: ToolDefinition) => void;
  getStartupBlock?: () => string;
}

export function createMemoryExtension(
  options: MemoryExtensionOptions,
): ExtensionFactory {
  return (pi) => {
    for (const chatTool of MEMORY_CHAT_TOOLS) {
      const name = chatTool.function.name;
      const tool = defineTool({
        name,
        label: name,
        description: chatTool.function.description ?? "",
        parameters: chatTool.function.parameters as never,
        promptSnippet: chatTool.function.description,
        promptGuidelines: MEMORY_TOOL_GUIDELINES[name] ?? [],
        async execute(_toolCallId, params) {
          const result = await executeMemoryTool({
            name,
            args: (params ?? {}) as Record<string, unknown>,
            service: options.service,
            workspaceKey: options.workspaceKey,
            sessionId: options.sessionId,
            runId: options.getRunId(),
          });
          return result as never;
        },
      });
      options.guardTool(tool);
      pi.registerTool(tool as never);
    }

    pi.on("before_agent_start", async (event) => {
      const rules = Object.values(MEMORY_TOOL_GUIDELINES)
        .flat()
        .map((guideline) => `- ${guideline}`)
        .join("\n");
      const block = await options.service.buildPromptBlock({
        workspaceKey: options.workspaceKey,
      });
      const sections = [
        "## Memory tool rules",
        rules,
        block,
        options.getStartupBlock?.(),
      ].filter(Boolean);
      return { systemPrompt: `${event.systemPrompt}\n\n${sections.join("\n\n")}` };
    });
  };
}
