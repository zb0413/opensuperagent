import { mkdirSync } from "node:fs";
import type { CliToolDetails, CliToolInput, ToolDefinition, ToolsOptionEntry } from "@tomsun28/pizza";
import type { EventEmitter } from "node:events";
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
import type { WorkerDefinitionSpec } from "../types.js";
import { mergeModelParams, modelSamplingParams } from "../llm/sampling.js";
import { configLimits } from "../llm/model-catalog.js";
import { ContextRun } from "../context/index.js";
import type { ContextUsage } from "../context/index.js";
import type { FacadeFactory, SessionFacadeHandle } from "./manager.js";
import { TaggingStore, type EventAppendInput } from "./tagging-store.js";
import {
  ROUTER_CHAT_TOOLS,
  WATCHDOG_CHAT_TOOLS,
  executeRouterTool,
} from "../llm/tools-router.js";
import { submitResultCommand } from "../worker/commands.js";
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
  executeMemoryTool,
  isMemoryTool,
  sanitizeMemoryToolArgs,
  sanitizeMemoryToolResult,
} from "../memory/tools.js";
import { createMemoryRuntimeHooks } from "../memory/runtime-hooks.js";
import { workerCliGuard } from "./native-worker-tools.js";
import { DEFAULT_MAX_TOKENS } from "../defaults.js";
import {
  createAgentOsCliCommands,
  createAgentOsOperations,
  createAgentOsVm,
} from "../execution/agentos/index.js";

import { installLlmSseGuard, registerLlmProviderBaseUrl } from "./llm-sse-guard.js";

type Pizza = typeof import("@tomsun28/pizza");
let sdk: Promise<Pizza> | undefined;
function loadPizza() {
  installLlmSseGuard();
  return (sdk ??= import("@tomsun28/pizza"));
}
export async function ensurePizzaRuntime(): Promise<void> {
  await loadPizza();
}

type EventQuery = {
  after_sequence?: number;
  thread_id?: string;
  types?: string[];
  reverse?: boolean;
  limit?: number;
};

/** Duck-typed surface of pizza's SqliteEventStore (not exported at package root). */
type EventStoreLike = {
  append(e: EventAppendInput): unknown;
  appendBatch?(e: EventAppendInput[]): unknown;
  query?(
    filter: EventQuery,
  ): { payload?: unknown; idempotency_key?: string; sequence: number }[];
  flush?(): Promise<void>;
  head_sequence?: number;
  [key: string]: unknown;
};

// Pizza releases its advisory lock file but leaves its four process
// listeners registered. Remove those exact callbacks when the facade closes.
// Serialize setup so concurrent sessions cannot capture each other's hooks.
let sessionSetup: Promise<unknown> = Promise.resolve();
function createSessionWithCleanup(
  pizza: Pizza,
  options: Parameters<Pizza["createSessionFacade"]>[0],
) {
  const setup = sessionSetup.then(async () => {
    const processHooks: EventEmitter = process;
    const signals = ["exit", "SIGINT", "SIGTERM", "SIGHUP"] as const;
    const before = new Map(
      signals.map((signal) => [
        signal,
        new Set(processHooks.listeners(signal)),
      ]),
    );
    const added = () =>
      signals.flatMap((signal) =>
        processHooks
          .listeners(signal)
          .filter(
            (listener) =>
              !before.get(signal)!.has(listener) &&
              ["onSignal", "onExit"].includes(listener.name) &&
              /release\(\)/.test(String(listener)),
          )
          .map((listener) => ({ signal, listener })),
      );
    try {
      const created = await pizza.createSessionFacade(options);
      const hooks = added();
      created.facade.addDisposer(() => {
        for (const { signal, listener } of hooks)
          processHooks.removeListener(
            signal,
            listener as (...args: unknown[]) => void,
          );
      });
      return created;
    } catch (error) {
      for (const { signal, listener } of added())
        processHooks.removeListener(
          signal,
          listener as (...args: unknown[]) => void,
        );
      throw error;
    }
  });
  sessionSetup = setup.catch(() => undefined);
  return setup;
}

/**
 * Pizza-backed session facade: the durable event log at
 * sessions/<owner>/<id>/events.sqlite gives runs resumable context, and
 * TaggingStore marks each run's first USER_MESSAGE for replay dedup.
 */
export function createPizzaFacadeFactory(deps: {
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
    const pizza = await loadPizza();
    const owner = session.owner;
    const isRouter = owner === "router";
    const isWatchdog = owner === "watchdog";
    const isAgent = isRouter || isWatchdog;
    const task = isAgent ? null : await deps.store.tasks.get(owner);
    if (!isAgent && !task) {
      throw new Error(`Worker session ${owner} has no task`);
    }
    const workDir = cwd ?? task?.workspacePath ?? deps.paths.root;
    const definition = inputDefinition ?? task?.definition;
    if (definition)
      validateWorkerTools(definition, {
        registeredMcpServers: deps.mcp?.registeredNames(),
      });
    const allowShell = definition?.cli?.allowShell ?? false;
    const skills = task
      ? pizza.loadSkillsFromDir({ dir: deps.paths.taskSkills(owner), source: "task" })
      : { skills: [], diagnostics: [] };
    const checkCli = task ? workerCliGuard(workDir, skills.skills, allowShell) : undefined;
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

    const agentDir = join(dirname(session.eventsPath), "agent");
    mkdirSync(agentDir, { recursive: true });
    const auth = pizza.AuthStorage.inMemory();
    const registry = pizza.ModelRegistry.inMemory(auth);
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
    const resolveModel = () => {
      const { cfg, modelId } = currentConfig();
      registerLlmProviderBaseUrl(cfg.baseUrl, owner);
      registry.registerProvider(cfg.provider, {
        baseUrl: cfg.baseUrl,
        apiKey: cfg.apiKey,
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
      auth.setRuntimeApiKey(cfg.provider, cfg.apiKey || "unused");
      const model = registry.find(cfg.provider, modelId);
      if (!model)
        throw new Error(`Model ${cfg.provider}/${modelId} unavailable`);
      const sampling = modelSamplingParams(cfg);
      if (sampling) model.samplingParams = sampling;
      return model;
    };
    await refreshLimits();
    const model = resolveModel();
    const redact = (message: string) => deps.redact?.(message) ?? message;
    const logValue = (value: unknown): unknown =>
      deps.redactor ? deps.redactor.value(value) : value;
    const chatTools = [
      ...(isRouter
        ? ROUTER_CHAT_TOOLS
        : isWatchdog
          ? WATCHDOG_CHAT_TOOLS
          : []),
      ...MEMORY_CHAT_TOOLS,
    ];

    let activeRunId = "";
    const memoryHooks = createMemoryRuntimeHooks({
      service: deps.memory,
      workspaceKey: workDir,
      getRunId: () => activeRunId,
    });
    let yielded = false;
    let toolTail: Promise<unknown> = Promise.resolve();
    let facade: Awaited<ReturnType<Pizza["createSessionFacade"]>>["facade"];
    let aborted = false;
    let llmCalls = 0;
    let lastAssistantText = "";
    let overBudget = false;
    let contextRun: ContextRun | null = null;
    let currentUsage: ContextUsage | null = null;
    const maxCalls = isAgent
      ? (deps.maxCalls?.("router") ?? DEFAULT_ROUTER_MAX_CALLS)
      : (deps.maxCalls?.("worker", definition) ?? DEFAULT_WORKER_MAX_CALLS);
    // Truncation + read dedupe + failure feedback for model-facing tool results.
    const toolResultGovernor = new ToolResultGovernor(
      resolveToolResultLimits(deps.contextLimits?.toolResult),
    );
    const controlTools: ToolDefinition[] = chatTools.map((tool) => ({
      name: tool.function.name,
      label: tool.function.name,
      description: tool.function.description ?? "",
      parameters: pizza.Type.Unsafe(tool.function.parameters),
      async execute(toolCallId, params) {
        const args = (params ?? {}) as Record<string, unknown>;
        if (isMemoryTool(tool.function.name)) {
          return await executeMemoryTool({
            name: tool.function.name,
            args,
            service: deps.memory,
            workspaceKey: workDir,
            sessionId: session.id,
            runId: activeRunId,
          });
        }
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
          content: [{ type: "text", text: typeof result === "string" ? result : JSON.stringify(result) }],
        };
      },
    }));
    const mcpTools: ToolDefinition[] = deps.mcp
      ? deps.mcp.toolsFor(definition).map((tool) => ({
          name: tool.exposedName,
          label: tool.exposedName,
          description: `[MCP:${tool.server}] ${tool.description ?? tool.name}`,
          parameters: pizza.Type.Unsafe(tool.inputSchema),
          async execute(_toolCallId, params) {
            const text = await deps.mcp!.callTool(
              tool.exposedName,
              (params ?? {}) as Record<string, unknown>,
            );
            return {
              details: { server: tool.server, tool: tool.name, result: text },
              content: [{ type: "text", text }],
            };
          },
        }))
      : [];

    const agentOsCommands = sandbox && operations
      ? createAgentOsCliCommands({
          operations,
          handle: sandbox,
          config: deps.sandbox,
          skills: skills.skills.map((skill) => ({
            name: skill.name,
            description: skill.description,
            filePath: skill.filePath,
            baseDir: skill.baseDir,
            disableModelInvocation: skill.disableModelInvocation,
          })),
        })
      : [];
    const enabledTools = new Set<string>(definition?.tools ?? []);
    const tools: ToolsOptionEntry[] = definition ? [
      ...agentOsCommands
        .filter((command) => enabledTools.has(agentOsLegacyName(command.name)))
        .map((command) => pizza.defineCliCommand(command)),
      ...(allowShell ? ["shell" as const] : []),
      pizza.defineCliCommand(submitResultCommand({
        controls: deps.workerControls,
        taskId: owner,
        sessionId: session.id,
        runId: () => activeRunId,
      })),
    ] : [];

    function guardTool(tool: ToolDefinition, beforeExecute?: (...args: Parameters<ToolDefinition["execute"]>) => void) {
      const execute = tool.execute;
      tool.execute = (...args) => {
        const runId = activeRunId;
        // Serialize tool batches within a Run; implementation and result format
        // for CLI/file/skill operations belong entirely to Pizza.
        const execution = toolTail.then(async () => {
          args[2]?.throwIfAborted();
          if (runId !== activeRunId) throw new Error("Tool belongs to an earlier Run");
          if (!runId || yielded || (await deps.store.runs.get(runId))?.status !== "submitted")
            throw new Error("Run is no longer active");
          if (!isAgent && deps.store.tasks.isTerminal((await deps.store.tasks.get(owner))!.status))
            throw new Error("Task is closed");
          const invalid = validateToolArguments(args[1], tool.parameters);
          if (invalid) throw new Error(`Invalid tool arguments: ${invalid}`);
          // Normalize the CLI command so the cache key matches the value used
          // after execution (beforeExecute rewrites _read → _osa_read in place).
          const rawCommand =
            tool.name === "cli"
              ? (args[1] as CliToolInput | undefined)?.command
              : undefined;
          const normalizedCommand = rawCommand
            ? rewriteAgentOsCommand(rawCommand.trim())
            : undefined;
          const cached = toolResultGovernor.peekRead(
            runId,
            tool.name,
            tool.name === "cli" ? normalizedCommand : args[1],
            normalizedCommand?.split(/\s+/, 1)[0],
          );
          if (cached !== undefined) {
            return {
              content: [{ type: "text", text: duplicateNotice(cached) }],
              details: {},
            } as unknown as Awaited<ReturnType<ToolDefinition["execute"]>>;
          }
          beforeExecute?.(...args);
          let result;
          try {
            result = await execute(...args);
          } catch (error) {
            // For the umbrella `cli` tool the meaningful name is the
            // sub-command (e.g. _read, _submit_result), not "cli".
            const rawCommand =
              tool.name === "cli"
                ? (args[1] as CliToolInput | undefined)?.command
                : undefined;
            const label = rawCommand ? `cli ${rawCommand.trim().slice(0, 60)}` : tool.name;
            throw formatToolError(label, args[1], error);
          }
          const details = result.details as CliToolDetails | undefined;
          const commandName = details?.command?.name;
          const legacyName = commandName ? agentOsLegacyName(commandName) : undefined;
          if (details?.command && legacyName && legacyName !== commandName) {
            result = {
              ...result,
              details: {
                ...details,
                command: { ...details.command, name: legacyName },
              },
            };
          }
          const command = (result.details as CliToolDetails | undefined)?.command;
          const submitted = command?.name === "_submit_result" &&
            (command.details as { result?: { ok?: boolean } } | undefined)?.result?.ok;
          if (!isAgent && (submitted || deps.store.tasks.isTerminal((await deps.store.tasks.get(owner))!.status))) {
            yielded = true;
            facade.abort();
          }
          if (!yielded && llmCalls >= maxCalls) {
            overBudget = true;
            facade.abort();
          }
          const governedCommand = (result.details as CliToolDetails | undefined)?.command?.name;
          return toolResultGovernor.govern({
            runId,
            toolName: tool.name,
            commandName: governedCommand,
            // For cli tools the full command text is the identity of the call.
            args:
              tool.name === "cli"
                ? (args[1] as CliToolInput | undefined)?.command
                : args[1],
            result,
          });
        });
        toolTail = execution.catch(() => undefined);
        return execution;
      };
    }
    controlTools.forEach((tool) => guardTool(tool));
    mcpTools.forEach((tool) => guardTool(tool));

    let dynamicSystemPrompt = systemPrompt ?? "";
    const created = await createSessionWithCleanup(pizza, {
      cwd: workDir,
      agentDir,
      storagePath: session.eventsPath,
      workspaceId: "opensuperagent",
      threadId: session.id,
      authStorage: auth,
      modelRegistry: registry,
      settingsManager: pizza.SettingsManager.inMemory({}),
      resourceLoaderOptions: {
        systemPrompt: systemPrompt ?? "",
        systemPromptOverride: (base) => dynamicSystemPrompt || base,
        noExtensions: true,
        noBuiltinExtensions: true,
        noSkills: true,
        skillsOverride: () => skills,
        noBuiltinSkills: true,
        noPromptTemplates: true,
        noThemes: true,
        noContextFiles: true,
      },
      model,
      thinkingLevel: "off",
      tools,
      shell: allowShell && operations ? { operations: operations.bash } : undefined,
      customTools: [...controlTools, ...mcpTools],
      safeModeDefault: false,
      approvalUi: false,
      isMainAgent: false,
    });
    facade = created.facade;
    if (sandbox) {
      facade.addDisposer(() => {
        void sandbox.dispose().catch(() => undefined);
      });
    }
    if (checkCli) {
      const cli = facade.getToolDefinition("cli");
      if (!cli?.resolve) {
        await facade.disposeAsync();
        throw new Error("Pizza Worker CLI is unavailable");
      }
      const resolve = cli.resolve;
      guardTool(cli, (id, input) => {
        const cliInput = input as CliToolInput;
        cliInput.command = rewriteAgentOsCommand(cliInput.command);
        // Re-resolve through Pizza inside the queue, after earlier tools have
        // finished. The CLI uses this same parsed command for execution.
        checkCli(cliInput.command, resolve(cliInput, id)?.command);
      });
    }
    const eventStore = created.runtime.store as unknown as EventStoreLike;

    // Route appends through TaggingStore so each run's first USER_MESSAGE
    // carries idempotency_key = run:<runId>. SqliteEventStore is not exported
    // by the package, so the proxy is applied onto the live instance.
    const tagging = new TaggingStore({
      append: eventStore.append.bind(eventStore),
      appendBatch: eventStore.appendBatch?.bind(eventStore),
    });
    try {
      eventStore.append = (e: EventAppendInput) => tagging.append(e);
      if (typeof eventStore.appendBatch === "function")
        eventStore.appendBatch = (es: EventAppendInput[]) =>
          tagging.appendBatch(es);
    } catch (error) {
      await facade.disposeAsync();
      throw new Error("Pizza event store cannot be tagged", { cause: error });
    }

    facade.subscribe((event) => {
      const payload =
        (event as { payload?: Record<string, unknown> }).payload ?? {};
      switch (event.type) {
        case "LLM_CALL_REQUESTED":
          contextRun?.capture(payload);
          if (++llmCalls > maxCalls) {
            overBudget = true;
            queueMicrotask(() => facade.abort());
          }
          break;
        case "AGENT_MESSAGE_END": {
          contextRun?.capture(payload);
          const text = contentText(payload.content);
          if (text) {
            lastAssistantText = text;
            deps.events.emit({
              scope: owner,
              kind: "assistant",
              summary: redact(text.slice(0, 240)),
            });
          }
          break;
        }
        case "TOOL_EXECUTION_START": {
          const toolName = String(payload.tool_name ?? "tool");
          deps.events.emit({
            scope: owner,
            kind: "tool",
            summary: toolName,
            payload: {
              runId: activeRunId,
              toolCallId: payload.tool_call_id,
              args: logValue(sanitizeMemoryToolArgs(toolName, payload.arguments)),
            },
          });
          break;
        }
        case "TOOL_EXECUTION_END": {
          const toolName = String(payload.tool_name ?? "tool");
          const runId = activeRunId;
          const logged = logValue(
            sanitizeMemoryToolResult(toolName, toolResult(payload)),
          );
          deps.events.emit({
            scope: owner,
            kind: "tool_result",
            summary: `${toolName} → ${redact(summarize(logged))}`,
            payload: {
              runId: activeRunId,
              toolCallId: payload.tool_call_id,
              isError: !!payload.is_error,
              details: undefined,
              result: logged,
            },
          });
          if (payload.is_error && runId && !yielded && !aborted) {
            void memoryHooks
              .onToolError({
                toolName,
                errorText: redact(summarize(logged)),
                runId,
              })
              .then((block) => {
                if (block && activeRunId === runId && !yielded && !aborted)
                  facade.steer(block);
              })
              .catch(() => undefined);
          }
          break;
        }
        case "AGENT_ERROR": {
          const runId = activeRunId;
          const errorText = redact(String(payload.error ?? "agent error"));
          deps.events.emit({
            scope: owner,
            kind: "error",
            summary: errorText,
          });
          if (runId && !yielded && !aborted) {
            void memoryHooks
              .onToolError({ toolName: "agent", errorText, runId })
              .then((block) => {
                if (block && activeRunId === runId && !yielded && !aborted)
                  facade.steer(block);
              })
              .catch(() => undefined);
          }
          break;
        }
      }
    });

    const lastMessageEnd = (afterSequence: number) =>
      eventStore.query?.({
        after_sequence: afterSequence,
        thread_id: session.id,
        types: ["AGENT_MESSAGE_END"],
        reverse: true,
        limit: 1,
      })?.[0];

    const handle: SessionFacadeHandle = {
      session,
      tagging,
      async prompt(text) {
        const active = await deps.store.runs.findActive(session.id);
        if (!active) return;
        aborted = false;
        yielded = false;
        llmCalls = 0;
        lastAssistantText = "";
        overBudget = false;
        // Snapshot credentials and model once per Run, including reused sessions.
        await refreshLimits();
        const runModel = resolveModel();
        facade.setModel(runModel, "off");
        const basePrompt =
          isRouter && deps.routerSystemPrompt
            ? await deps.routerSystemPrompt()
            : (systemPrompt ?? "");
        const memoryBlock = await deps.memory.buildPromptBlock({
          workspaceKey: workDir,
        });
        const startupBlock = await memoryHooks.buildStartupBlock();
        const memorySections = [memoryBlock, startupBlock].filter(Boolean);
        dynamicSystemPrompt = memorySections.length
          ? `${basePrompt}\n\n${memorySections.join("\n\n")}`.trim()
          : basePrompt;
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
        if (!facade.resourceLoader)
          throw new Error("Pizza resource loader is unavailable");
        await facade.resourceLoader.reload();
        activeRunId = active.id;
        memoryHooks.beginRun(active.id);
        tagging.beginRun(active.id);
        deps.events.emit({
          scope: owner,
          kind: "prompt",
          summary: redact(text.slice(0, 200)),
          payload: { runId: active.id, model: modelName, resolvedModel: { provider: runModel.provider, id: runModel.id } },
        });
        const startSequence = eventStore.head_sequence ?? 0;
        try {
          await facade.prompt(text);
          const messages = eventStore.query?.({
            types: ["USER_MESSAGE"],
            thread_id: session.id,
            after_sequence: startSequence,
          });
          if (
            messages?.length !== 1 ||
            messages[0]?.idempotency_key !== `run:${active.id}` ||
            tagging.pendingRunId
          )
            throw new Error(
              "Pizza Run has no unique durable submission receipt",
            );
          await eventStore.flush?.();
          if (overBudget)
            throw new Error(`Model call budget exceeded (${maxCalls})`);
          const payload = (lastMessageEnd(startSequence)?.payload ?? {}) as {
            stop_reason?: string;
            error_message?: string;
          };
          const usage = currentUsage;
          if (
            !yielded &&
            !aborted &&
            payload.stop_reason &&
            payload.stop_reason !== "stop" &&
            payload.stop_reason !== "aborted"
          ) {
            const suppressed =
              usage && contextRun
                ? await contextRun.handleOverflow(
                    payload.stop_reason,
                    usage,
                    redact(lastAssistantText),
                  )
                : false;
            if (!suppressed)
              throw new Error(
                stopReasonMessage(payload.stop_reason, payload.error_message),
              );
          }
        } catch (err) {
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
          if (run?.status === "submitted" && !aborted) {
            await deps.store.runs.transition(active.id, "submitted", "completed");
          }
          const finalRun = await deps.store.runs.get(active.id);
          deps.events.emit({
            scope: owner,
            kind: thisRunStatus(finalRun?.status),
            summary: `Run ${active.id} ${finalRun?.status ?? "ended"}`,
            payload: { runId: active.id },
          });
        }
      },
      async abort(reason) {
        aborted = true;
        facade.abort();
        const active = await deps.store.runs.findActive(session.id);
        if (active)
          await deps.store.runs.transition(
            active.id,
            active.status as "pending" | "submitted",
            "aborted",
          );
        deps.events.emit({
          scope: owner,
          kind: "aborted",
          summary: reason ?? "aborted",
        });
      },
      async close() {
        facade.abort();
        await facade.disposeAsync();
      },
    };
    return handle;
  };
}

const AGENTOS_COMMAND_MAP: Readonly<Record<string, string>> = {
  _read: "_osa_read",
  _write: "_osa_write",
  _edit: "_osa_edit",
  _skill: "_osa_skill",
};

const AGENTOS_LEGACY_MAP: Readonly<Record<string, string>> = {
  _osa_read: "_read",
  _osa_write: "_write",
  _osa_edit: "_edit",
  _osa_skill: "_skill",
};

function agentOsLegacyName(command: string): string {
  return AGENTOS_LEGACY_MAP[command] ?? command;
}

function rewriteAgentOsCommand(input: string): string {
  const trimmed = input.trimStart();
  const match = /^(_read|_write|_edit|_skill)(?=\s|$)/.exec(trimmed);
  if (!match) return input;
  return `${AGENTOS_COMMAND_MAP[match[1]!]}${trimmed.slice(match[1]!.length)}`;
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
  if (stop === "length") {
    return "Response exceeded the length limit; narrow the task scope.";
  }
  const code = message?.match(/^(\d{3}):/)?.[1];
  if (code === "401" || code === "403") return "Model auth failed (401/403)";
  if (code === "402") return "Model provider balance insufficient (402)";
  if (code === "429") return "Model rate limited (429)";
  if (code && Number(code) >= 500)
    return `Model provider unavailable (${code})`;
  return message ?? `Agent turn ended without completing (${stop})`;
}

function thisRunStatus(status?: string): string {
  return status === "completed"
    ? "run_completed"
    : status === "aborted"
      ? "aborted"
      : "run_failed";
}

function toolResult(payload: Record<string, unknown>): unknown {
  const details = payload.details as (CliToolDetails & {
    result?: unknown;
  }) | undefined;
  const commandDetails = details?.command?.details as { result?: unknown } | undefined;
  return details?.result ?? commandDetails?.result ?? payload.result;
}
