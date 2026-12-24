import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  DEFAULT_CONTEXT_LIMITS,
  DEFAULT_ROUTER_MAX_CALLS,
  DEFAULT_WORKER_MAX_CALLS,
  type AgentOwner,
  type SandboxConfig,
} from "../config.js";
import type { Store } from "../storage/index.js";
import type { DataPaths } from "../paths.js";
import type { RouterTools } from "../router/tools.js";
import type { WorkerControls } from "../worker/controls.js";
import type { EventBus } from "../events/bus.js";
import type { LlmConfig, ModelLimits } from "../llm/types.js";
import type { ContextLimitsConfig } from "../config.js";
import type { ModelCatalog } from "../llm/model-catalog.js";
import type {
  HandoffDirective,
  TaskQuestion,
  WorkerDefinitionSpec,
} from "../types.js";
import { mergeModelParams, modelSamplingParams } from "../llm/sampling.js";
import { configLimits } from "../llm/model-catalog.js";
import { ContextRun } from "../context/index.js";
import type { ContextUsage } from "../context/index.js";
import type { FacadeFactory, SessionFacadeHandle } from "./manager.js";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import {
  ROUTER_CHAT_TOOLS,
  WATCHDOG_CHAT_TOOLS,
  executeRouterTool,
} from "../llm/tools-router.js";
import {
  QUESTION_HINT,
  RESULT_SCHEMA,
  validateResult,
} from "../worker/commands.js";
import { validateWorkerTools } from "../worker/definition.js";
import { validateToolArguments } from "../llm/tool-validation.js";
import {
  ToolResultGovernor,
  duplicateNotice,
  formatToolError,
  resolveToolResultLimits,
} from "../llm/tool-result-governor.js";
import type { AgentMemoryService } from "../memory/service.js";
import type { McpClientManager } from "../mcp/index.js";
import type { Redactor } from "../logging/index.js";
import {
  MEMORY_CHAT_TOOLS,
  sanitizeMemoryToolArgs,
  sanitizeMemoryToolResult,
} from "../memory/tools.js";
import { createMemoryExtension } from "../memory/pi-extension.js";
import { DEFAULT_MAX_TOKENS } from "../defaults.js";
import { createMemoryRuntimeHooks } from "../memory/runtime-hooks.js";
import {
  createAgentOsOperations,
  createAgentOsPiTools,
  createAgentOsVm,
} from "../execution/agentos/index.js";

type PiCoding = typeof import("@earendil-works/pi-coding-agent");
type PiAi = typeof import("@earendil-works/pi-ai");
type Model = NonNullable<
  ReturnType<PiCoding["ModelRuntime"]["prototype"]["getModel"]>
>;
type ToolExecuteArgs = Parameters<ToolDefinition["execute"]>;

import { installLlmSseGuard, registerLlmProviderBaseUrl } from "./llm-sse-guard.js";

let sdk: Promise<{ coding: PiCoding; ai: PiAi }> | undefined;
function loadPi(): Promise<{ coding: PiCoding; ai: PiAi }> {
  installLlmSseGuard();
  return (sdk ??= Promise.all([
    import("@earendil-works/pi-coding-agent"),
    import("@earendil-works/pi-ai"),
  ]).then(([coding, ai]) => ({ coding, ai })));
}
export async function ensurePiRuntime(): Promise<void> {
  await loadPi();
}

const PI_TOOLS: Record<string, string> = {
  _read: "read",
  _write: "write",
  _edit: "edit",
};

function toolSchema(coding: PiCoding, schema: Record<string, unknown>) {
  return coding.defineTool({
    name: "schema",
    label: "schema",
    description: "schema",
    parameters: schema as never,
    async execute() {
      return { content: [], details: undefined };
    },
  }).parameters;
}

function contentText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .filter(
      (c): c is { type: string; text?: string } =>
        !!c && c.type === "text" && typeof c.text === "string",
    )
    .map((c) => c.text ?? "")
    .join("\n")
    .trim();
}

function summarize(value: unknown): string {
  try {
    const s = typeof value === "string" ? value : (JSON.stringify(value) ?? "");
    return s.length > 160 ? `${s.slice(0, 160)}…` : s;
  } catch {
    return String(value);
  }
}

function stopReasonMessage(stop: string, message?: string): string {
  if (stop === "length")
    return "Response exceeded the length limit; narrow the task scope.";
  const code = message?.match(/^(\d{3}):/)?.[1];
  if (code === "401" || code === "403") return "Model auth failed (401/403)";
  if (code === "402") return "Model provider balance insufficient (402)";
  if (code === "429") return "Model rate limited (429)";
  if (code && Number(code) >= 500)
    return `Model provider unavailable (${code})`;
  return message ?? `Agent turn ended without completing (${stop})`;
}

function invalidToolArgumentsMessage(
  toolName: string,
  value: unknown,
  invalid: string,
): string {
  const base = `Invalid tool arguments: ${invalid}`;
  if (toolName !== "_submit_result") return base;
  const args =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  if (!args) return base;
  const wrapped =
    typeof args.arguments === "string" &&
    !["outcome", "notice", "summary"].some((key) => Object.hasOwn(args, key));
  if (!wrapped) return base;
  return `${base}. _submit_result expects a flat JSON object whose fields are top-level tool arguments (outcome, notice, summary, and optional artifacts/artifactTypes/questions/handoff). Do not wrap the JSON in an "arguments" field and do not invoke it as a shell/CLI command; retry with the same fields passed directly at the top level.`;
}

function statusKind(status?: string): string {
  return status === "completed"
    ? "run_completed"
    : status === "aborted"
      ? "aborted"
      : "run_failed";
}

/**
 * Pi Agent backed session facade. The SDK runs in-process; OSA owns the Run
 * lifecycle and records completion in agent_run_receipts for crash recovery.
 */
export function createPiFacadeFactory(deps: {
  store: Store;
  paths: DataPaths;
  routerTools: RouterTools;
  workerControls: WorkerControls;
  events: EventBus;
  resolveModel: (owner: "router" | "worker" | "watchdog", profile?: string) => LlmConfig;
  resolveWorkerDefinition?: (def: WorkerDefinitionSpec) => LlmConfig;
  modelParams?: (owner: "router" | "worker" | "watchdog") => Partial<LlmConfig>;
  maxCalls?: (owner: AgentOwner, definition?: WorkerDefinitionSpec) => number;
  routerSystemPrompt?: () => string | Promise<string>;
  redact?: (message: string) => string;
  redactor?: Redactor;
  memory: AgentMemoryService;
  mcp?: McpClientManager;
  sandbox: SandboxConfig;
  /** Probed model context limits; optional for backward-compatible test factories. */
  modelCatalog?: ModelCatalog;
  contextLimits?: ContextLimitsConfig;
}): FacadeFactory {
  return async ({
    session,
    cwd,
    systemPrompt,
    model: modelName,
    definition: inputDefinition,
  }) => {
    const { coding, ai } = await loadPi();
    const owner = session.owner;
    const isRouter = owner === "router";
    const isWatchdog = owner === "watchdog";
    const isAgent = isRouter || isWatchdog;
    const task = isAgent ? null : await deps.store.tasks.get(owner);
    if (!isAgent && !task) throw new Error(`Worker session ${owner} has no task`);
    const workDir = cwd ?? task?.workspacePath ?? deps.paths.root;
    const definition = inputDefinition ?? task?.definition;
    if (definition)
      validateWorkerTools(definition, {
        registeredMcpServers: deps.mcp?.registeredNames(),
      });
    const allowShell = definition?.cli?.allowShell ?? false;
    const redact = (message: string) => deps.redact?.(message) ?? message;
    const logValue = (value: unknown): unknown =>
      deps.redactor ? deps.redactor.value(value) : value;

    const agentDir = join(dirname(session.eventsPath), "agent");
    mkdirSync(agentDir, { recursive: true });
    const runtime = await coding.ModelRuntime.create({
      credentials: new ai.InMemoryCredentialStore(),
      modelsStore: new ai.InMemoryModelsStore(),
      modelsPath: null,
      refreshOnCreate: false,
      allowModelNetwork: false,
    });

    const cfgOwner = isWatchdog ? "watchdog" : isRouter ? "router" : "worker";
    const currentConfig = () => {
      const cfg = mergeModelParams(
        !isAgent && definition && deps.resolveWorkerDefinition
          ? deps.resolveWorkerDefinition(definition)
          : deps.resolveModel(cfgOwner, modelName),
        deps.modelParams?.(cfgOwner),
      );
      const modelId = isRouter || isWatchdog ? cfg.routerModel : cfg.workerModel;
      return { cfg, modelId };
    };
    let activeLimits: ModelLimits | null = null;
    const refreshLimits = async () => {
      if (!deps.modelCatalog) {
        activeLimits = null;
        return;
      }
      const { cfg, modelId } = currentConfig();
      activeLimits = await deps.modelCatalog.resolve(cfg, modelId);
    };
    const resolveModel = (): Model => {
      const { cfg, modelId } = currentConfig();
      registerLlmProviderBaseUrl(cfg.baseUrl, owner);
      runtime.registerProvider(cfg.provider, {
        baseUrl: cfg.baseUrl,
        apiKey: cfg.apiKey || "unused",
        api:
          cfg.protocol === "anthropic"
            ? "anthropic-messages"
            : "openai-completions",
        models: [
          {
            id: modelId,
            name: modelId,
            reasoning: false,
            input: ["text"],
            contextWindow:
              activeLimits?.contextWindow ?? cfg.contextWindow ?? 128000,
            maxTokens: activeLimits?.maxTokens ?? cfg.maxTokens ?? DEFAULT_MAX_TOKENS,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          },
        ],
      });
      runtime.setRuntimeApiKey(cfg.provider, cfg.apiKey || "unused");
      const model = runtime.getModel(cfg.provider, modelId);
      if (!model) throw new Error(`Model ${cfg.provider}/${modelId} unavailable`);
      const sampling = modelSamplingParams(cfg);
      if (sampling) model.samplingParams = sampling;
      return model;
    };

    await refreshLimits();
    const initialModel = resolveModel();
    let activeRunId = "";
    const memoryHooks = createMemoryRuntimeHooks({
      service: deps.memory,
      workspaceKey: workDir,
      getRunId: () => activeRunId,
    });
    let startupMemoryBlock = "";
    let yielded = false;
    let toolTail: Promise<unknown> = Promise.resolve();
    let aborted = false;
    let llmCalls = 0;
    let lastAssistantText = "";
    let overBudget = false;
    let contextRun: ContextRun | null = null;
    let currentUsage: ContextUsage | null = null;
    let abortRun = () => {};
    const maxCalls = isAgent
      ? (deps.maxCalls?.("router") ?? DEFAULT_ROUTER_MAX_CALLS)
      : (deps.maxCalls?.("worker", definition) ?? DEFAULT_WORKER_MAX_CALLS);
    // Truncation + read dedupe + failure feedback for model-facing tool results.
    const toolResultGovernor = new ToolResultGovernor(
      resolveToolResultLimits(deps.contextLimits?.toolResult),
    );

    function guardTool(tool: ToolDefinition) {
      const execute = tool.execute;
      tool.execute = (...args) => {
        const runId = activeRunId;
        const execution = toolTail.then(async () => {
          args[2]?.throwIfAborted();
          if (runId !== activeRunId) throw new Error("Tool belongs to an earlier Run");
          if (
            !runId ||
            yielded ||
            (await deps.store.runs.get(runId))?.status !== "submitted"
          )
            throw new Error("Run is no longer active");
          if (!isAgent && deps.store.tasks.isTerminal((await deps.store.tasks.get(owner))!.status))
            throw new Error("Task is closed");
          const invalid = validateToolArguments(args[1], tool.parameters as Record<string, unknown>);
          if (invalid)
            throw new Error(
              invalidToolArgumentsMessage(tool.name, args[1], invalid),
            );
          // Identical reads within a Run are served from cache: skip execution
          // entirely so the redundant tool round never reaches the model.
          const cached = toolResultGovernor.peekRead(runId, tool.name, args[1]);
          if (cached !== undefined) {
            return {
              content: [{ type: "text", text: duplicateNotice(cached) }],
              details: {},
            } as unknown as Awaited<ReturnType<ToolDefinition["execute"]>>;
          }
          let result;
          try {
            result = await execute(...args);
          } catch (error) {
            throw formatToolError(tool.name, args[1], error);
          }
          if (!yielded && llmCalls >= maxCalls) {
            overBudget = true;
            queueMicrotask(abortRun);
          }
          return toolResultGovernor.govern({
            runId,
            toolName: tool.name,
            args: args[1],
            result,
          });
        });
        toolTail = execution.catch(() => undefined);
        return execution as ReturnType<ToolDefinition["execute"]>;
      };
    }

    const settingsManager = coding.SettingsManager.inMemory({
      cacheWarming: "off",
    });
    const sessionManager = coding.SessionManager.inMemory(workDir);
    const skills = task
      ? coding.loadSkillsFromDir({
          dir: deps.paths.taskSkills(owner),
          source: "task",
        })
      : { skills: [], diagnostics: [] };
    let dynamicSystemPrompt = systemPrompt ?? "";
    const loader = new coding.DefaultResourceLoader({
      cwd: workDir,
      agentDir,
      settingsManager,
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      systemPrompt: systemPrompt ?? "",
      skillsOverride: () => skills,
      extensionFactories: [
        (pi) => {
          pi.on("before_agent_start", async (event) =>
            dynamicSystemPrompt && dynamicSystemPrompt !== event.systemPrompt
              ? { systemPrompt: dynamicSystemPrompt }
              : undefined,
          );
        },
        createMemoryExtension({
          service: deps.memory,
          workspaceKey: workDir,
          sessionId: session.id,
          getRunId: () => activeRunId,
          guardTool,
          getStartupBlock: () => startupMemoryBlock,
        }),
      ],
    });
    await loader.reload();

    const sandbox = definition
      ? await createAgentOsVm({
          config: deps.sandbox,
          hostWorkspace: workDir,
          hostSkills: deps.paths.taskSkills(owner),
        })
      : null;
    const operations = sandbox
      ? createAgentOsOperations(sandbox, deps.sandbox)
      : null;
    const agentOsTools = sandbox && operations
      ? createAgentOsPiTools({ cwd: sandbox.paths.workspace, operations, allowShell })
      : [];

    const chatTools = [
      ...(isRouter
        ? ROUTER_CHAT_TOOLS
        : isWatchdog
          ? WATCHDOG_CHAT_TOOLS
          : []),
    ];

    const controlTools: ToolDefinition[] = chatTools.map((tool) =>
      coding.defineTool({
        name: tool.function.name,
        label: tool.function.name,
        description: tool.function.description ?? "",
        parameters: tool.function.parameters as never,
        promptSnippet: tool.function.description,
        async execute(toolCallId: ToolExecuteArgs[0], params: ToolExecuteArgs[1]) {
          const args = (params ?? {}) as Record<string, unknown>;
          const result = await executeRouterTool({
            tools: deps.routerTools,
            store: deps.store,
            sessionId: session.id,
            runId: activeRunId,
            toolCallId,
            name: tool.function.name,
            args,
          });
          return {
            details: { result },
            content: [
              {
                type: "text",
                text:
                  typeof result === "string" ? result : JSON.stringify(result),
              },
            ],
          };
        },
      } as never),
    );

    const submitTool: ToolDefinition | null = definition
      ? coding.defineTool({
          name: "_submit_result",
          label: "_submit_result",
          description: `Submit this Task's result and notify its user. ${QUESTION_HINT} Add an optional handoff directive to route the next stage through the Router. Pass a flat JSON object with outcome, notice, summary (and optional artifacts, artifactTypes, questions, handoff) directly as the tool's top-level arguments; do not wrap the JSON in an "arguments" field and do not invoke it as a shell/CLI command.`,
          parameters: toolSchema(coding, RESULT_SCHEMA),
          promptSnippet: `Submit the final task outcome; required to finish a task. ${QUESTION_HINT} Pass the fields directly as top-level arguments (flat JSON object, no "arguments" wrapper, not a shell/CLI command). Use the optional handoff field to delegate the next stage.`,
          async execute(toolCallId: ToolExecuteArgs[0], params: ToolExecuteArgs[1]) {
            const args = validateResult(params);
            const result = await deps.workerControls.submitResult({
              taskId: owner,
              sessionId: session.id,
              runId: activeRunId,
              toolCallId,
              outcome: args.outcome as "completed" | "failed" | "needs_input",
              notice: args.notice as string,
              summary: args.summary as string,
              artifacts: args.artifacts as string[] | undefined,
              artifactTypes: args.artifactTypes as string[] | undefined,
              questions: args.questions as TaskQuestion[] | undefined,
              handoff: args.handoff as HandoffDirective | undefined,
            });
            if (result.ok) {
              yielded = true;
              queueMicrotask(() => void agentSession.abort());
            }
            return {
              details: { result },
              content: [{ type: "text", text: JSON.stringify(result) }],
            };
          },
        } as never)
      : null;

    const mcpTools: ToolDefinition[] = deps.mcp
      ? deps.mcp.toolsFor(definition).map((tool) =>
          coding.defineTool({
            name: tool.exposedName,
            label: tool.exposedName,
            description: `[MCP:${tool.server}] ${tool.description ?? tool.name}`,
            parameters: toolSchema(coding, tool.inputSchema),
            promptSnippet:
              `[MCP:${tool.server}] ${tool.description ?? tool.name}`,
            async execute(_toolCallId: ToolExecuteArgs[0], params: ToolExecuteArgs[1]) {
              const text = await deps.mcp!.callTool(
                tool.exposedName,
                (params ?? {}) as Record<string, unknown>,
              );
              return {
                details: { server: tool.server, tool: tool.name, result: text },
                content: [{ type: "text", text }],
              };
            },
          } as never),
        )
      : [];

    const piToolNames = definition
      ? Array.from(
          new Set(
            definition.tools
              .map((tool) => PI_TOOLS[tool])
              .filter((name): name is string => !!name)
              .concat(allowShell ? [process.platform === "win32" ? "powershell" : "bash"] : []),
          ),
        )
      : [];
    const toolNames = [
      ...piToolNames,
      ...controlTools.map((tool) => tool.name),
      ...MEMORY_CHAT_TOOLS.map((tool) => tool.function.name),
      ...mcpTools.map((tool) => tool.name),
      ...(submitTool ? [submitTool.name] : []),
    ];

    controlTools.forEach(guardTool);
    agentOsTools.forEach(guardTool);
    mcpTools.forEach(guardTool);
    if (submitTool) guardTool(submitTool);

    const { session: agentSession } = await coding.createAgentSession({
      cwd: workDir,
      agentDir,
      modelRuntime: runtime,
      model: initialModel,
      thinkingLevel: "off",
      tools: toolNames,
      customTools: [
        ...controlTools,
        ...agentOsTools,
        ...mcpTools,
        ...(submitTool ? [submitTool] : []),
      ],
      resourceLoader: loader,
      sessionManager,
      settingsManager,
    });
    agentSession.agent.toolExecution = "sequential";
    abortRun = () => void agentSession.abort();

    if (definition) {
      const previousGuard = agentSession.agent.beforeToolCall;
      agentSession.agent.beforeToolCall = async (context, signal) => {
        const toolName = context.toolCall.name;
        if ((toolName === "bash" || toolName === "powershell") && !allowShell)
          return { block: true, reason: "Shell commands are not permitted" };
        return previousGuard?.(context, signal);
      };
    }

    agentSession.subscribe((event) => {
      const e = event as { type: string; [key: string]: unknown };
      switch (e.type) {
        case "turn_start":
          contextRun?.capture(e);
          if (++llmCalls > maxCalls) {
            overBudget = true;
            queueMicrotask(() => void agentSession.abort());
          }
          break;
        case "message_end": {
          contextRun?.capture(e);
          const text = contentText(
            (e.message as { content?: unknown } | undefined)?.content,
          );
          if (text && (e.message as { role?: string })?.role === "assistant") {
            lastAssistantText = text;
            deps.events.emit({
              scope: owner,
              kind: "assistant",
              summary: redact(text.slice(0, 240)),
            });
          }
          break;
        }
        case "tool_execution_start": {
          const toolName = String(e.toolName ?? "tool");
          deps.events.emit({
            scope: owner,
            kind: "tool",
            summary: toolName,
            payload: {
              runId: activeRunId,
              toolCallId: e.toolCallId,
              args: logValue(sanitizeMemoryToolArgs(toolName, e.args)),
            },
          });
          break;
        }
        case "tool_execution_end": {
          const toolName = String(e.toolName ?? "tool");
          const runId = activeRunId;
          const result = e.result;
          const rawResult =
            (result as { details?: { result?: unknown } })?.details?.result ?? result;
          const logged = logValue(sanitizeMemoryToolResult(toolName, rawResult));
          deps.events.emit({
            scope: owner,
            kind: "tool_result",
            summary: `${toolName} → ${redact(summarize(logged))}`,
            payload: {
              runId: activeRunId,
              toolCallId: e.toolCallId,
              isError: !!e.isError,
              details: undefined,
              result: logged,
            },
          });
          if (e.isError && runId && !yielded && !aborted) {
            void memoryHooks
              .onToolError({ toolName, errorText: redact(summarize(rawResult)), runId })
              .then((block) => {
                if (block && activeRunId === runId && !yielded && !aborted)
                  void agentSession.steer(block);
              })
              .catch(() => undefined);
          }
          break;
        }
      }
    });

    const handle: SessionFacadeHandle = {
      session,
      tagging: null,
      async prompt(text) {
        const active = await deps.store.runs.findActive(session.id);
        if (!active) return;
        aborted = false;
        yielded = false;
        llmCalls = 0;
        lastAssistantText = "";
        overBudget = false;
        activeRunId = active.id;
        memoryHooks.beginRun(active.id);
        await refreshLimits();
        const runModel = resolveModel();
        await agentSession.setModel(runModel, {});
        const basePrompt =
          isRouter && deps.routerSystemPrompt
            ? await deps.routerSystemPrompt()
            : (systemPrompt ?? "");
        dynamicSystemPrompt = basePrompt;
        startupMemoryBlock = await memoryHooks.buildStartupBlock();
        const limits = activeLimits ?? configLimits(currentConfig().cfg);
        const ctx = new ContextRun({
          config: deps.contextLimits ?? DEFAULT_CONTEXT_LIMITS,
          limits,
          memory: deps.memory,
          workspaceKey: workDir,
          sessionId: session.id,
          runId: active.id,
          scope: owner,
          events: deps.events,
          store: deps.store,
        });
        const prepared = await ctx.prepare([dynamicSystemPrompt, text], text);
        currentUsage = prepared.usage;
        if (prepared.injection)
          dynamicSystemPrompt = `${dynamicSystemPrompt}\n\n${prepared.injection}`.trim();
        contextRun = ctx;
        agentSession.setActiveToolsByName(toolNames);
        deps.events.emit({
          scope: owner,
          kind: "prompt",
          summary: redact(text.slice(0, 200)),
          payload: {
            runId: active.id,
            model: modelName,
            resolvedModel: { provider: runModel.provider, id: runModel.id },
          },
        });
        await deps.store.agentReceipts.begin(active.id, session.id, "pi");
        try {
          await agentSession.prompt(text);
          if (overBudget) throw new Error(`Model call budget exceeded (${maxCalls})`);
          const messages = agentSession.state.messages;
          const last = [...messages].reverse().find((m) => m.role === "assistant") as
            | { stopReason?: string; errorMessage?: string }
            | undefined;
          const stop = last?.stopReason;
          const usage = currentUsage;
          if (
            !yielded &&
            !aborted &&
            stop &&
            stop !== "stop" &&
            stop !== "aborted"
          ) {
            const suppressed =
              usage && contextRun
                ? await contextRun.handleOverflow(
                    stop,
                    usage,
                    redact(lastAssistantText),
                  )
                : false;
            if (!suppressed)
              throw new Error(stopReasonMessage(stop, last?.errorMessage));
          }
          await deps.store.agentReceipts.finish(active.id, "completed");
        } catch (err) {
          await deps.store.agentReceipts.finish(
            active.id,
            aborted ? "aborted" : "failed",
          );
          await deps.store.runs.transition(
            active.id,
            "submitted",
            aborted ? "aborted" : "failed",
          );
          deps.events.emit({
            scope: owner,
            kind: "error",
            summary: redact(String(err)),
          });
          throw err;
        } finally {
          if (contextRun) {
            try {
              currentUsage = await contextRun.finish([
                dynamicSystemPrompt,
                text,
              ]);
            } catch {
              // Never mask the Run outcome for a metrics write failure.
            }
            contextRun = null;
          }
          const run = await deps.store.runs.get(active.id);
          if (run?.status === "submitted" && aborted)
            await deps.store.runs.transition(active.id, "submitted", "aborted");
          if (run?.status === "submitted" && !aborted)
            await deps.store.runs.transition(active.id, "submitted", "completed");
          const finalRun = await deps.store.runs.get(active.id);
          deps.events.emit({
            scope: owner,
            kind: statusKind(finalRun?.status),
            summary: `Run ${active.id} ${finalRun?.status ?? "ended"}`,
            payload: { runId: active.id },
          });
        }
      },
      async abort(reason) {
        aborted = true;
        void agentSession.abort();
        const active = await deps.store.runs.findActive(session.id);
        if (active) {
          await deps.store.agentReceipts.finish(active.id, "aborted");
          await deps.store.runs.transition(
            active.id,
            active.status as "pending" | "submitted",
            "aborted",
          );
        }
        deps.events.emit({
          scope: owner,
          kind: "aborted",
          summary: reason ?? "aborted",
        });
      },
      async close() {
        void agentSession.abort();
        agentSession.dispose();
        await sandbox?.dispose();
      },
    };
    return handle;
  };
}
