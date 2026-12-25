import { mkdirSync } from "node:fs";
import { agentMaxCalls, roleModelParams, type AppConfig } from "./config.js";
import { ModelCatalog } from "./llm/model-catalog.js";
import { DataPaths, DATA_SUBDIRS } from "./paths.js";
import { InstanceLock } from "./instance-lock.js";
import { Store } from "./storage/index.js";
import { Ingress } from "./ingress/index.js";
import { DeliveryService } from "./delivery/index.js";
import { ConsoleChannelIngress } from "./channels/index.js";
import { ScheduledChannelIngress } from "./channels/scheduled.js";
import { Scheduler, type ScheduledSubmitInput } from "./scheduler/index.js";
import {
  WorkspaceManager,
  CommandRunner,
  GoalWorkspaceService,
} from "./execution/index.js";
import {
  SessionManager,
  createAgentFacadeFactory,
  ensureAgentRuntime,
  installLlmSseGuard,
  type FacadeFactory,
} from "./session/index.js";
import { buildRouterSystemPrompt } from "./router/prompts.js";
import { RouterTools, RouterLoop } from "./router/index.js";
import { WorkerControls, WorkerLoop } from "./worker/index.js";
import { validateWorkerTools } from "./worker/definition.js";
import { Supervisor } from "./supervisor/index.js";
import { WatchdogLoop } from "./watchdog/index.js";
import { EventBus } from "./events/bus.js";
import { SettingsStore } from "./settings/store.js";
import {
  configureLogging,
  createAppRedactor,
  type Redactor,
  type SafeLogger,
} from "./logging/index.js";
import { Adapters } from "./channels/adapters/index.js";
import { FeishuConnection } from "./channels/feishu-connection.js";
import {
  FeishuSetupService,
  type FeishuSetupOverrides,
} from "./channels/feishu-setup.js";
import type {
  AgentType,
  HandoffRelationKind,
  HandoffResult,
  IngressInput,
  Task,
  TaskAnswer,
  TaskQuestion,
  WorkerDefinitionSpec,
} from "./types.js";
import { HttpError } from "./channels/http.js";
import { resolveAgentType, resolveRoleAgentType } from "./agent-type.js";
import {
  createWorkerAllowlist,
  filterEnabledDefinitions,
  type WorkerPredicate,
} from "./worker/allowlist.js";
import type { LlmConfig } from "./llm/types.js";
import type { IngressResult } from "./ingress/index.js";
import { HandoffService } from "./handoff/index.js";
import { TriageCompletionService } from "./triage/index.js";
import { collectTeamWorkerIds } from "./team/index.js";
import { normalizeTaskQuestions } from "./tasks/questions.js";
import { reserveTaskForTrigger } from "./tasks/create.js";
import { TimingAnalysisService } from "./tasks/timing-analysis.js";
import { CostAnalysisService } from "./tasks/cost-analysis.js";
import { AgentMemoryService } from "./memory/service.js";
import {
  McpClientManager,
  registryFromConfig,
  type McpRegistry,
} from "./mcp/index.js";

/** @deprecated Use HandoffResult; kept as an alias for API compatibility. */
export type HandoffTaskResult = HandoffResult;

const ANSWERS_MARKER = "## 用户确认的答案（来自等待任务页面）";

function applyAnswersToObjective(
  objective: string,
  questions: TaskQuestion[],
  answers: TaskAnswer[],
): string {
  const base = objective.split(ANSWERS_MARKER)[0]!.trimEnd();
  const byId = new Map(questions.map((question) => [question.id, question]));
  const lines = answers.map((answer) => {
    const question = byId.get(answer.id);
    const value = Array.isArray(answer.value)
      ? answer.value.join("、")
      : String(answer.value);
    return `- ${question?.prompt ?? answer.id}：${value}`;
  });
  return `${base}\n\n${ANSWERS_MARKER}\n${lines.join("\n") || "(无)"}`;
}

function routeTargetIds(decision: IngressResult["decision"]): string[] {
  if (decision?.kind === "task") return [decision.taskId];
  if (decision?.kind === "tasks") return decision.taskIds;
  return [];
}

function routeObserverIds(decision: IngressResult["decision"]): string[] {
  if (
    decision?.kind === "task" ||
    decision?.kind === "tasks" ||
    decision?.kind === "router"
  )
    return decision.observerTaskIds ?? [];
  return [];
}

export class App {
  readonly paths: DataPaths;
  readonly lock: InstanceLock;
  readonly events: EventBus;
  readonly ingress: Ingress;
  readonly delivery: DeliveryService;
  readonly console: ConsoleChannelIngress;
  readonly scheduled: ScheduledChannelIngress;
  readonly scheduler: Scheduler;
  readonly workspaces: WorkspaceManager;
  readonly goalWorkspaces: GoalWorkspaceService;
  readonly runner: CommandRunner;
  readonly sessions: SessionManager;
  readonly routerTools: RouterTools;
  readonly routerLoop: RouterLoop;
  readonly workerControls: WorkerControls;
  readonly handoffService: HandoffService;
  readonly triageCompletion: TriageCompletionService;
  readonly workerLoop: WorkerLoop;
  readonly watchdogLoop: WatchdogLoop;
  readonly supervisor: Supervisor;
  readonly settings: SettingsStore;
  readonly redactor: Redactor;
  readonly logger: SafeLogger;
  readonly adapters: Adapters;
  readonly feishuConnection: FeishuConnection;
  readonly feishuSetup: FeishuSetupService;
  readonly mcpRegistry: McpRegistry;
  readonly mcp: McpClientManager;
  readonly memory: AgentMemoryService;
  readonly timingAnalysis: TimingAnalysisService;
  readonly costAnalysis: CostAnalysisService;
  private readonly hasTestFacade: boolean;
  private readonly workerAllowed: WorkerPredicate;
  get engineMode(): "pizza" | "pi" {
    return this.config.supervisor.agent_type;
  }
  get routerAgentType(): AgentType {
    return resolveRoleAgentType(
      this.config.router.agent_type,
      this.config.supervisor.agent_type,
    );
  }
  get watchdogAgentType(): AgentType {
    return resolveRoleAgentType(
      this.config.watchdog.agent_type,
      this.config.supervisor.agent_type,
    );
  }
  get agentMode(): "llm" | "unconfigured" {
    return this.hasTestFacade || this.settings.ready ? "llm" : "unconfigured";
  }

  /** Worker definitions enabled by the union of all team workers. */
  async enabledDefinitions(): Promise<WorkerDefinitionSpec[]> {
    return filterEnabledDefinitions(
      this.workerAllowed,
      await this.store.catalog.listActiveDefinitions(),
    );
  }

  isWorkerEnabled(id: string): boolean {
    return this.workerAllowed(id);
  }

  private pumpTimer: NodeJS.Timeout | null = null;
  private stopping = false;
  private pendingPumps = new Set<Promise<void>>();
  private ingressQueue: Promise<void> = Promise.resolve();

  private constructor(
    readonly config: AppConfig,
    readonly store: Store,
    settings: SettingsStore,
    opts?: {
      testFacadeFactory?: FacadeFactory;
      legacyLlm?: LlmConfig | null;
      feishuSetup?: FeishuSetupOverrides;
    },
  ) {
    this.paths = new DataPaths(config.instance.data_root);
    this.lock = new InstanceLock(this.paths.instanceLock);
    this.workerAllowed = createWorkerAllowlist(collectTeamWorkerIds(config.teams));
    this.mcpRegistry = registryFromConfig(config);
    this.mcp = new McpClientManager(this.mcpRegistry.enabled());
    this.hasTestFacade = !!opts?.testFacadeFactory;
    this.settings = settings;
    this.redactor = createAppRedactor(() => settings.knownSecrets(), config);
    settings.useRedactor(this.redactor);
    this.logger = configureLogging(this.redactor);
    this.events = new EventBus(this.store, this.redactor);
    installLlmSseGuard({
      onDiagnostic: (diag) =>
        this.events.emit({
          scope: diag.scope,
          kind: "warning",
          summary: `Model SSE ${diag.reason} (attempt ${diag.attempt}, ${diag.detail})`,
          payload: { ...diag },
        }),
    });
    this.adapters = new Adapters(this.settings, this.store);
    this.ingress = new Ingress(this.store, this.paths, config, (source) => {
      if (source === "handoff") return true;
      if (source === "github" || source === "feishu" || source === "webhook")
        return this.settings.adapters[source].enabled;
      return config.sources.some((s) => s.source === source);
    });
    this.delivery = new DeliveryService(this.store, (delivery, error) =>
      this.events.emit({
        scope: "system",
        kind: "delivery",
        summary: `Delivery ${delivery.id} ${delivery.status}${error ? `: ${this.settings.redact(error)}` : ""}`,
        payload: {
          deliveryId: delivery.id,
          channel: delivery.channel,
          status: delivery.status,
        },
      }),
    );
    this.delivery.register(this.adapters.github);
    this.delivery.register(this.adapters.feishu);
    this.delivery.register(this.adapters.webhook);
    this.console = new ConsoleChannelIngress(this.ingress);
    this.scheduled = new ScheduledChannelIngress(this.ingress);
    this.scheduler = new Scheduler(this.store, (input) => this.submitScheduled(input));
    this.workspaces = new WorkspaceManager(this.paths);
    this.goalWorkspaces = new GoalWorkspaceService({
      store: this.store,
      paths: this.paths,
      events: this.events,
    });
    this.runner = new CommandRunner(this.store, this.paths, config);

    this.routerTools = new RouterTools(
      this.store,
      this.paths,
      this.delivery,
      this.workspaces,
      async (taskId, operationId) => {
        if (operationId) await this.runner.stop(operationId);
        void this.sessions.get(taskId)?.abort("stop");
        this.events.emit({
          scope: taskId,
          kind: "stop",
          summary: `Task ${taskId} stopped`,
        });
        void this.goalWorkspaces.finalize(taskId, "cancelled");
      },
      this.workerAllowed,
      this.goalWorkspaces,
      config.teams,
    );
    this.workerControls = new WorkerControls(
      this.store,
      this.delivery,
      this.events,
      async ({ taskId, directive, outcome }) => {
        await this.handoffService.requestHandoff({
          sourceTaskId: taskId,
          targetDefinition: directive.targetDefinition,
          objective: directive.objective,
          artifactIndex: directive.artifactIndex,
          artifactTypes: directive.artifactTypes,
          artifactPath: directive.artifactPath,
          copyArtifactsFrom: directive.copyArtifactsFrom,
          autoDispatch: directive.autoDispatch,
          relationKind: directive.relationKind,
          continueFromTaskId: directive.continueFromTaskId,
          taskItemIds: directive.taskItemIds,
          changedFiles: directive.changedFiles,
          completionNotice: directive.completionNotice,
          reason: directive.reason,
          sourceOutcome: outcome,
          initiatedBy: "worker",
        });
      },
      async ({ taskId, outcome }) => {
        await this.goalWorkspaces.finalize(taskId, outcome);
      },
      async ({ taskId, outcome, definitionId }) => {
        await this.triageCompletion.notifyWorkerCompletion({
          taskId,
          outcome,
          definitionId,
        });
      },
      new Set(
        (config.teams ?? [])
          .map((team) => team.triage)
          .filter((id): id is string => !!id),
      ),
      this.paths,
    );
    this.handoffService = new HandoffService({
      store: this.store,
      paths: this.paths,
      events: this.events,
      ingress: this.ingress,
      isWorkerEnabled: this.workerAllowed,
      enabledDefinitions: () => this.enabledDefinitions(),
      onConfirmed: (taskId) => this.goalWorkspaces.finalize(taskId, "completed"),
    });
    this.triageCompletion = new TriageCompletionService(
      this.store,
      this.handoffService,
      config.teams ?? [],
      this.events,
      this.paths,
      config.execution.autoRetry,
    );

    this.memory = new AgentMemoryService(
      this.store.agentMemories,
      (message) => this.settings.redact(message),
    );
    this.timingAnalysis = new TimingAnalysisService({
      store: this.store,
      events: this.events,
      settings: this.settings,
    });
    this.costAnalysis = new CostAnalysisService({
      store: this.store,
      events: this.events,
      settings: this.settings,
      pricing: config.cost_pricing,
    });
    const deps = {
      store: this.store,
      routerTools: this.routerTools,
      workerControls: this.workerControls,
      events: this.events,
      memory: this.memory,
      mcp: this.mcp,
    };
    const paramsByRole = roleModelParams(config);
    const modelCatalog = new ModelCatalog(
      config.context_limits.probeEnabled,
      config.context_limits.probeCacheTtlMs,
    );
    const agentFactory = createAgentFacadeFactory(
      {
        ...deps,
        paths: this.paths,
        sandbox: config.execution.sandbox,
        modelCatalog,
        contextLimits: config.context_limits,
      resolveModel: (owner, profile) => this.settings.resolve(owner, profile),
      resolveWorkerDefinition: (def) => this.settings.resolveDefinition(def),
      modelParams: (owner) => paramsByRole[owner],
      maxCalls: (owner, definition) => agentMaxCalls(config, owner, definition),
      routerSystemPrompt: async () =>
        buildRouterSystemPrompt(config, await this.enabledDefinitions()),
        redact: (message) => this.settings.redact(message),
        redactor: this.redactor,
      },
      config.supervisor.agent_type,
    );
    this.sessions = new SessionManager(
      this.store,
      this.paths,
      opts?.testFacadeFactory ?? agentFactory,
    );
    this.routerLoop = new RouterLoop(
      this.store,
      this.sessions,
      config,
      this.paths,
      this.workerAllowed,
      this.routerTools,
      this.events,
    );
    this.workerLoop = new WorkerLoop(
      this.store,
      this.sessions,
      this.workerControls,
      this.events,
      config.instance.max_active_tasks,
      this.paths,
      (message) => this.settings.redact(message),
      config.supervisor.agent_type,
      this.workerAllowed,
      this.mcp,
      config.execution.sandbox.workspaceMount,
    );
    this.watchdogLoop = new WatchdogLoop(
      this.store,
      this.sessions,
      this.paths,
      this.events,
      config,
    );
    this.supervisor = new Supervisor(
      this.store,
      config,
      this.sessions,
      this.events,
    );
    this.feishuConnection = new FeishuConnection(
      this.settings,
      this.adapters.feishu,
      async (input) => {
        await this.submitExternal(input);
        queueMicrotask(() => {
          void this.pump();
        });
      },
      this.events,
    );
    this.feishuSetup = new FeishuSetupService(
      this.settings,
      this.adapters.feishu,
      this.feishuConnection,
      opts?.feishuSetup,
    );
  }

  static async create(
    config: AppConfig,
    opts?: {
      testFacadeFactory?: FacadeFactory;
      legacyLlm?: LlmConfig | null;
      feishuSetup?: FeishuSetupOverrides;
    },
  ): Promise<App> {
    const store = await Store.open(config);
    const settings = await SettingsStore.open(config, store.settings);
    return new App(config, store, settings, opts);
  }

  async start(): Promise<void> {
    if (!this.hasTestFacade) {
      const agentTypes = new Set<AgentType>([
        this.config.supervisor.agent_type,
        this.routerAgentType,
        this.watchdogAgentType,
      ]);
      for (const definition of await this.enabledDefinitions())
        agentTypes.add(resolveAgentType(definition, this.config.supervisor.agent_type));
      await Promise.all(
        [...agentTypes].map((agentType) => ensureAgentRuntime(agentType)),
      );
    }
    await this.mcp.initialize();
    for (const definition of await this.enabledDefinitions()) {
      try {
        validateWorkerTools(definition, {
          registeredMcpServers: this.mcp.registeredNames(),
        });
      } catch (error) {
        this.logger.warn(
          `[mcp] worker ${definition.id}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    ensureDataDirs(this.paths.root);
    this.lock.acquire();

    const knownDefinitions = new Set(
      (await this.store.catalog.listActiveDefinitions()).map((definition) => definition.id),
    );
    const unknownWorkers = collectTeamWorkerIds(this.config.teams).filter(
      (id) => !knownDefinitions.has(id),
    );
    if (unknownWorkers.length > 0) {
      this.logger.warn(
        `[teams] unknown or inactive worker definitions: ${unknownWorkers.join(", ")}`,
      );
    }

    const ops = await this.runner.recoverIncomplete();
    if (ops > 0) this.logger.info(`[recover] finalized ${ops} operations`);

    const runs = await this.sessions.recoverIncomplete();
    if (runs > 0) this.logger.info(`[recover] handled ${runs} incomplete runs`);

    const goals = await this.goalWorkspaces.recoverPending();
    if (goals > 0) this.logger.info(`[recover] settled ${goals} goal workspaces`);

    for (const t of await this.store.triggers.listPending()) {
      await this.store.triggers.setStatus(t.id, "pending", "routed");
      await this.store.inbox.insertOrGet({ target: "router", triggerId: t.id });
    }

    if (!this.hasTestFacade && this.settings.ready) {
      await this.sessions.open("router", {
        agentType: this.routerAgentType,
        systemPrompt: buildRouterSystemPrompt(
          this.config,
          await this.enabledDefinitions(),
        ),
        model: this.config.router.model ?? this.config.models.router,
      });
    }

    await this.delivery.recoverInterrupted();
    await this.delivery.flushPending();

    this.supervisor.start();
    this.scheduler.start();
    this.feishuConnection.reconcile();
    void this.feishuSetup.ensureEventSubscription().catch((error) => {
      this.logger.warn(
        `[feishu] event subscription check failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
    this.pumpTimer = setInterval(() => {
      void this.pump();
    }, 400);
    this.pumpTimer.unref();

    this.events.emit({
      scope: "system",
      kind: "started",
      summary: `OpenSuperAgent started (data_root=${this.paths.root}, agent=${this.agentMode})`,
    });
    this.logger.info(`[app] data_root=${this.paths.root}`);
    this.logger.info(`[app] agent=${this.agentMode}`);
  }

  async stop(): Promise<void> {
    if (this.pumpTimer) {
      clearInterval(this.pumpTimer);
      this.pumpTimer = null;
    }
    this.stopping = true;
    this.feishuSetup.stop();
    this.feishuConnection.stop();
    this.scheduler.stop();
    this.supervisor.stop();
    await this.sessions.closeAll();
    await this.mcp.close();
    await Promise.allSettled([...this.pendingPumps]);
    this.lock.release();
    await this.store.close();
  }

  async submitConsole(input: {
    text: string;
    actorId?: string;
    taskId?: string | null;
    threadId?: string | null;
    steer?: boolean;
    stopTaskId?: string;
    continueFromTaskId?: string;
    /** Validated working directory for a new goal; carried in the trigger payload. */
    workingDir?: string | null;
  }): Promise<IngressResult> {
    const result = await this.console.submit(input);
    if (input.steer) {
      for (const taskId of routeTargetIds(result.decision))
        void this.sessions.get(taskId)?.abort("steer");
    }
    const scopes = [
      ...(result.decision?.kind === "tasks"
        ? result.decision.taskIds
        : [input.taskId ?? "router"]),
      ...routeObserverIds(result.decision),
    ];
    for (const scope of new Set(scopes)) {
      this.events.emit({
        scope,
        kind: "ingress",
        summary: this.settings.redact(input.text.slice(0, 120)),
        payload: {
          triggerId: result.trigger.id,
          decision: result.decision,
          duplicate: result.duplicate,
        },
      });
    }
    if (
      result.decision?.kind === "control" &&
      result.decision.action === "stop"
    ) {
      await this.handleStop(result.decision.taskId);
    }
    return result;
  }

  /**
   * Reserve a placeholder Task for a router-bound ingress result so the caller
   * can return a taskId immediately. The Router later adopts the same Task by
   * originTriggerId, so the id stays stable through classification.
   */
  private async reserveIngressTask(
    result: IngressResult,
    text: string,
    label: string,
  ): Promise<IngressResult> {
    if (
      this.agentMode === "llm" &&
      !result.duplicate &&
      result.decision?.kind === "router" &&
      (await this.enabledDefinitions()).length > 0
    ) {
      const task = await reserveTaskForTrigger({
        store: this.store,
        triggerId: result.trigger.id,
        text,
      });
      this.events.emit({
        scope: task.id,
        kind: "task.reserved",
        summary: `Task ${task.id} reserved for an incoming ${label}`,
        payload: {
          taskId: task.id,
          triggerId: result.trigger.id,
        },
      });
      return { ...result, taskId: task.id };
    }
    return result;
  }

  /**
   * Accept a new console goal and reserve its Task synchronously so it is
   * visible in Task runs before the Router classifies it.
   */
  async createGoal(input: {
    text: string;
    workingDir?: string | null;
  }): Promise<IngressResult> {
    const result = await this.submitConsole({
      text: input.text,
      workingDir: input.workingDir,
    });
    return this.reserveIngressTask(result, input.text, "goal");
  }

  /**
   * Recover stuck/cancelled reservations by adopting them with a runnable worker.
   * Used by the recovery script and administrative tooling.
   */
  async recoverReservations(
    taskIds?: string[],
  ): Promise<{ adopted: string[]; cancelled: string[] }> {
    const defs = await this.enabledDefinitions();
    if (defs.length === 0)
      throw new Error("No enabled worker definition available for recovery");
    const triageIds = new Set(
      (this.config.teams ?? []).map((team) => team.triage).filter(Boolean),
    );
    const fallback = defs.find((def) => triageIds.has(def.id)) ?? defs[0]!;
    const result = await this.routerTools.recoverReservations({
      ...(taskIds?.length ? { taskIds } : {}),
      fallbackDefinition: fallback,
    });
    for (const taskId of result.adopted) {
      this.events.emit({
        scope: taskId,
        kind: "task.reservation_recovered",
        summary: `Task ${taskId} recovered for execution`,
        payload: { taskId, worker: fallback.id },
      });
    }
    return result;
  }

  /**
   * Start a follow-up request for a terminal Task. The source id travels in the
   * trigger payload so routing can keep the lineage and force the same worker;
   * the user-facing objective still goes through the normal Router path.
   */
  async continueTask(input: {
    sourceTaskId: string;
    objective?: string;
  }): Promise<IngressResult> {
    const source = await this.store.tasks.get(input.sourceTaskId);
    if (!source) throw new HttpError(404, "Task not found");
    if (!this.store.tasks.isTerminal(source.status))
      throw new HttpError(409, "Task must be terminal before it can be continued");
    const objective =
      input.objective?.trim() || `Continue Task ${source.id}: ${source.objective}`;
    const result = await this.submitConsole({
      text: objective,
      continueFromTaskId: source.id,
    });
    return this.reserveIngressTask(result, objective, "continuation");
  }

  /**
   * Approve a waiting task: settle it as completed before a user-selected
   * handoff is routed. Idempotent when the task is already completed.
   */
  async confirmTask(taskId: string): Promise<Task> {
    const task = await this.store.tasks.get(taskId);
    if (!task) throw new HttpError(404, "Task not found");
    if (task.status === "completed") return task;
    if (task.status !== "waiting")
      throw new HttpError(409, "Task is not waiting for confirmation");
    const settled = await this.store.tasks.transition(
      taskId,
      "waiting",
      "completed",
    );
    if (!settled) throw new HttpError(409, "Task is not waiting for confirmation");
    this.events.emit({
      scope: taskId,
      kind: "task.confirmed",
      summary: `Task ${taskId} confirmed and settled as completed`,
      payload: { taskId, traceId: task.traceId },
    });
    try {
      await this.goalWorkspaces.finalize(taskId, "completed");
    } catch (error) {
      this.events.emit({
        scope: taskId,
        kind: "error",
        summary: `Workspace finalization failed after task confirmation: ${this.settings.redact(String(error))}`,
        payload: { taskId, traceId: task.traceId },
      });
    }
    return (await this.store.tasks.get(taskId)) ?? { ...task, status: "completed" };
  }

  /** Route a handoff through the router; the downstream Task is created by RouterTools. */
  async createHandoffTask(input: {
    sourceTaskId: string;
    targetDefinition?: string;
    artifactIndex?: number;
    objective?: string;
    relationKind?: HandoffRelationKind;
    continueFromTaskId?: string;
  }): Promise<HandoffTaskResult> {
    return this.handoffService.requestHandoff({
      sourceTaskId: input.sourceTaskId,
      targetDefinition: input.targetDefinition,
      artifactIndex: input.artifactIndex,
      objective: input.objective,
      relationKind: input.relationKind,
      continueFromTaskId: input.continueFromTaskId,
      initiatedBy: "api",
    });
  }

  /** Collect structured answers, resume the original task, and let its worker continue. */
  async submitTaskAnswers(input: {
    taskId: string;
    answers: TaskAnswer[];
  }): Promise<{ task: Task; updated: boolean; resumed: boolean }> {
    const task = await this.store.tasks.get(input.taskId);
    if (!task) throw new HttpError(404, "Task not found");
    if (task.status !== "waiting")
      throw new HttpError(409, "Task is not waiting for input");
    const questions = normalizeTaskQuestions({
      questions: task.result?.questions,
      notice: task.result?.notice,
      summary: task.result?.summary,
    });
    const questionIds = new Set(questions.map((question) => question.id));
    const answers = (input.answers ?? []).filter((answer) =>
      questionIds.has(answer?.id),
    );
    for (const question of questions) {
      const answer = answers.find((item) => item.id === question.id);
      const value = answer?.value;
      const empty =
        value === undefined ||
        (Array.isArray(value) ? value.length === 0 : !String(value).trim());
      if (question.required && empty)
        throw new HttpError(400, `Answer required for ${question.id}`);
      if (value === undefined) continue;
      if (typeof value !== "string" && !Array.isArray(value))
        throw new HttpError(400, `${question.id} has an invalid answer`);
      if (Array.isArray(value) && value.some((item) => typeof item !== "string"))
        throw new HttpError(400, `${question.id} has an invalid answer`);
      if (question.type === "single") {
        if (Array.isArray(value))
          throw new HttpError(400, `${question.id} must be a single value`);
        if (question.options?.length && !question.options.includes(String(value)))
          throw new HttpError(400, `Invalid option for ${question.id}`);
      } else if (question.type === "multi") {
        if (!Array.isArray(value))
          throw new HttpError(400, `${question.id} must be a list`);
        if (
          question.options?.length &&
          value.some((item) => !question.options!.includes(String(item)))
        )
          throw new HttpError(400, `Invalid option for ${question.id}`);
      } else if (Array.isArray(value)) {
        throw new HttpError(400, `${question.id} must be text`);
      }
    }
    const objective = applyAnswersToObjective(task.objective, questions, answers);
    const externalId = `task-answers:${task.id}:${task.updatedAt}`;
    let updated: Task | null = null;
    await this.store.transaction(async () => {
      updated = await this.store.tasks.saveAnswersAndResume(
        task.id,
        answers,
        objective,
        questions,
      );
      if (!updated) throw new HttpError(409, "Task is no longer waiting");
      const trigger =
        (await this.store.triggers.findByExternal("system", externalId)) ??
        (await this.store.triggers.insert({
          source: "system",
          externalId,
          threadId: null,
          actorId: "system",
          payloadRef: `task:${task.id}`,
          preview:
            "User submitted answers on the waiting page. Continue the original objective using the updated requirements.",
          status: "routed",
        }));
      await this.store.inbox.insertOrGet({
        target: task.id,
        triggerId: trigger.id,
      });
    });
    const resumed = updated;
    if (!resumed) throw new HttpError(409, "Task is no longer waiting");
    this.events.emit({
      scope: task.id,
      kind: "answers.submitted",
      summary: `User answers collected for ${answers.length} question(s)`,
      payload: {
        questionCount: questions.length,
        answerCount: answers.length,
      },
    });
    return { task: resumed, updated: true, resumed: true };
  }

  async submitScheduled(input: ScheduledSubmitInput): Promise<IngressResult> {
    const result = await this.scheduled.submit(input);
    this.events.emit({
      scope: "system",
      kind: "scheduled",
      summary: `Scheduled task ${input.scheduleId} fired at ${input.scheduledAt}`,
      payload: {
        scheduleId: input.scheduleId,
        scheduledAt: input.scheduledAt,
        triggerId: result.trigger.id,
        duplicate: result.duplicate,
      },
    });
    return result;
  }

  submitExternal(input: IngressInput): Promise<IngressResult> {
    const accepted = this.ingressQueue.then(() => this.acceptExternal(input));
    this.ingressQueue = accepted.then(
      () => undefined,
      () => undefined,
    );
    return accepted;
  }

  private async acceptExternal(input: IngressInput): Promise<IngressResult> {
    const result = await this.store.transaction(async () => {
      const accepted = await this.ingress.accept(input);
      if (
        input.source === "feishu" &&
        input.threadId &&
        !accepted.duplicate &&
        accepted.trigger.status !== "ignored"
      ) {
        const payload = input.payload as { messageId: string; chatId: string };
        const messageId = input.threadId.endsWith(":p2p")
          ? payload.messageId
          : input.threadId.split(":").at(-1)!;
        await this.store.channelRoutes.upsert(
          "feishu",
          input.threadId,
          JSON.stringify({ messageId, chatId: payload.chatId }),
        );
      }
      return accepted;
    });
    const scopes = [
      ...(result.decision?.kind === "tasks"
        ? result.decision.taskIds
        : [result.decision?.kind === "task" ? result.decision.taskId : "router"]),
      ...routeObserverIds(result.decision),
    ];
    for (const scope of new Set(scopes)) {
      this.events.emit({
        scope,
        kind: "ingress",
        summary: `${input.source}: ${this.settings.redact(input.preview.slice(0, 120))}`,
        payload: {
          triggerId: result.trigger.id,
          source: input.source,
          decision: result.decision,
          duplicate: result.duplicate,
        },
      });
    }
    if (result.decision?.kind === "control")
      await this.handleStop(result.decision.taskId);
    return result;
  }

  async handleStop(taskId: string): Promise<void> {
    const session = await this.store.sessions.getByOwner("router");
    const run = session ? await this.store.runs.findActive(session.id) : null;
    await this.routerTools.stopTask({
      sessionId: session?.id ?? "router",
      toolCallId: `ctrl:stop:${taskId}:${Date.now()}`,
      runId: run?.id ?? "control",
      taskId,
    });
  }

  pump(): Promise<void> {
    if (this.stopping) return Promise.resolve();
    const promise = this.pumpOnce();
    this.pendingPumps.add(promise);
    void promise.finally(() => this.pendingPumps.delete(promise));
    return promise;
  }
  private async pumpOnce(): Promise<void> {
    try {
      const completed = await this.runner.poll();
      for (const opId of completed) {
        await this.workerLoop.notifyOperationComplete(opId);
        const op = await this.store.operations.get(opId);
        this.events.emit({
          scope: op?.taskId ?? "system",
          kind: "operation",
          summary: `Operation ${opId} finished`,
          payload: { operationId: opId },
        });
      }

      const canRun = this.hasTestFacade || this.settings.ready;
      const progress = await Promise.allSettled([
        canRun ? this.routerLoop.tick() : Promise.resolve(false),
        canRun ? this.workerLoop.tickAll() : Promise.resolve(0),
        canRun ? this.watchdogLoop.tick() : Promise.resolve(false),
        this.delivery.flushPending(),
      ]);
      for (const result of progress)
        if (result.status === "rejected")
          this.events.emit({
            scope: "system",
            kind: "error",
            summary: this.settings.redact(String(result.reason)),
          });
      const routed = progress[0]?.status === "fulfilled" && progress[0].value;
      const worked =
        progress[1]?.status === "fulfilled" ? Number(progress[1].value) : 0;
      const watched =
        progress[2]?.status === "fulfilled" && progress[2].value === true;
      const sent =
        (progress[3]?.status === "fulfilled" ? Number(progress[3].value) : 0) +
        (await this.delivery.flushPending());
      if (routed || worked > 0 || watched || sent > 0 || completed.length > 0) {
        this.events.emit({
          scope: "system",
          kind: "pump",
          summary: `router=${routed} workers=${worked} watchdog=${watched} deliveries=${sent} ops=${completed.length}`,
        });
      }
    } catch (err) {
      this.logger.error("[pump]", err);
      this.events.emit({
        scope: "system",
        kind: "error",
        summary: this.settings.redact(String(err)),
      });
    }
  }
}

export function ensureDataDirs(root: string): void {
  mkdirSync(root, { recursive: true });
  for (const sub of DATA_SUBDIRS) {
    mkdirSync(`${root}/${sub}`, { recursive: true });
  }
}
