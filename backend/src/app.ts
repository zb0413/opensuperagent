import { mkdirSync } from "node:fs";
import { roleModelParams, type AppConfig } from "./config.js";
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
  type FacadeFactory,
} from "./session/index.js";
import { buildRouterSystemPrompt } from "./router/prompts.js";
import { RouterTools, RouterLoop } from "./router/index.js";
import { WorkerControls, WorkerLoop } from "./worker/index.js";
import { Supervisor } from "./supervisor/index.js";
import { WatchdogLoop } from "./watchdog/index.js";
import { EventBus } from "./events/bus.js";
import { SettingsStore } from "./settings/store.js";
import { Adapters } from "./channels/adapters/index.js";
import { FeishuConnection } from "./channels/feishu-connection.js";
import type {
  AgentType,
  HandoffResult,
  IngressInput,
  WorkerDefinitionSpec,
} from "./types.js";
import { resolveAgentType, resolveRoleAgentType } from "./agent-type.js";
import {
  createWorkerAllowlist,
  filterEnabledDefinitions,
  type WorkerPredicate,
} from "./worker/allowlist.js";
import type { LlmConfig } from "./llm/types.js";
import type { IngressResult } from "./ingress/index.js";
import { createTaskForTrigger } from "./tasks/create.js";
import { HttpError } from "./channels/http.js";
import { HandoffService } from "./handoff/index.js";

export type ConsoleGoalResult = IngressResult & { taskId?: string };

/** @deprecated Use HandoffResult; kept as an alias for API compatibility. */
export type HandoffTaskResult = HandoffResult;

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
  readonly workerLoop: WorkerLoop;
  readonly watchdogLoop: WatchdogLoop;
  readonly supervisor: Supervisor;
  readonly settings: SettingsStore;
  readonly adapters: Adapters;
  readonly feishuConnection: FeishuConnection;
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

  /** Worker definitions enabled by the `works` config list. */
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
    opts?: { testFacadeFactory?: FacadeFactory; legacyLlm?: LlmConfig | null },
  ) {
    this.paths = new DataPaths(config.instance.data_root);
    this.lock = new InstanceLock(this.paths.instanceLock);
    this.workerAllowed = createWorkerAllowlist(config.works);
    this.events = new EventBus(this.store);
    this.hasTestFacade = !!opts?.testFacadeFactory;
    this.settings = settings;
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
          autoDispatch: directive.autoDispatch,
          relationKind: directive.relationKind,
          reason: directive.reason,
          sourceOutcome: outcome,
          initiatedBy: "worker",
        });
      },
      async ({ taskId, outcome }) => {
        await this.goalWorkspaces.finalize(taskId, outcome);
      },
    );
    this.handoffService = new HandoffService({
      store: this.store,
      paths: this.paths,
      events: this.events,
      ingress: this.ingress,
      isWorkerEnabled: this.workerAllowed,
      enabledDefinitions: () => this.enabledDefinitions(),
    });

    const deps = {
      store: this.store,
      routerTools: this.routerTools,
      workerControls: this.workerControls,
      events: this.events,
    };
    const paramsByRole = roleModelParams(config);
    const agentFactory = createAgentFacadeFactory(
      {
        ...deps,
        paths: this.paths,
        sandbox: config.execution.sandbox,
      resolveModel: (owner, profile) => this.settings.resolve(owner, profile),
      resolveWorkerDefinition: (def) => this.settings.resolveDefinition(def),
      modelParams: (owner) => paramsByRole[owner],
      routerSystemPrompt: async () =>
        buildRouterSystemPrompt(config, await this.enabledDefinitions()),
        redact: (message) => this.settings.redact(message),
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
  }

  static async create(
    config: AppConfig,
    opts?: { testFacadeFactory?: FacadeFactory; legacyLlm?: LlmConfig | null },
  ): Promise<App> {
    const store = await Store.open(config);
    const settings = await SettingsStore.open(config);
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
    ensureDataDirs(this.paths.root);
    this.lock.acquire();

    const knownDefinitions = new Set(
      (await this.store.catalog.listActiveDefinitions()).map((definition) => definition.id),
    );
    const unknownWorks = this.config.works.filter((id) => !knownDefinitions.has(id));
    if (unknownWorks.length > 0) {
      console.warn(
        `[works] unknown or inactive worker definitions: ${unknownWorks.join(", ")}`,
      );
    }

    const ops = await this.runner.recoverIncomplete();
    if (ops > 0) console.log(`[recover] finalized ${ops} operations`);

    const runs = await this.sessions.recoverIncomplete();
    if (runs > 0) console.log(`[recover] handled ${runs} incomplete runs`);

    const goals = await this.goalWorkspaces.recoverPending();
    if (goals > 0) console.log(`[recover] settled ${goals} goal workspaces`);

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
    this.pumpTimer = setInterval(() => {
      void this.pump();
    }, 400);
    this.pumpTimer.unref();

    this.events.emit({
      scope: "system",
      kind: "started",
      summary: `OpenSuperAgent started (data_root=${this.paths.root}, agent=${this.agentMode})`,
    });
    console.log(`[app] data_root=${this.paths.root}`);
    console.log(`[app] agent=${this.agentMode}`);
  }

  async stop(): Promise<void> {
    if (this.pumpTimer) {
      clearInterval(this.pumpTimer);
      this.pumpTimer = null;
    }
    this.stopping = true;
    this.feishuConnection.stop();
    this.scheduler.stop();
    this.supervisor.stop();
    await this.sessions.closeAll();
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
        summary: input.text.slice(0, 120),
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

  /** Accept a console goal and create its visible Task before returning. */
  async createConsoleGoal(input: {
    text: string;
    actorId?: string;
    /** Optional working directory; it is put under git and used as worktree source. */
    workingDir?: string | null;
  }): Promise<ConsoleGoalResult> {
    const result = await this.submitConsole({ text: input.text, actorId: input.actorId });
    if (result.duplicate || result.decision?.kind !== "router") return result;

    const trigger = await this.store.triggers.get(result.trigger.id);
    if (!trigger) return result;

    const definitions = await this.enabledDefinitions();
    if (definitions.length === 0)
      throw new HttpError(409, "No worker definition is enabled by config.works");
    const definition = definitions.find((d) => d.id === "triage") ?? definitions[0]!;

    const task = await this.store.transaction(async () => {
      const created = await createTaskForTrigger({
        store: this.store,
        paths: this.paths,
        workspaces: this.workspaces,
        goalWorkspaces: this.goalWorkspaces,
        ownerId: trigger.actorId ?? "owner",
        objective: input.text,
        definition,
        originTriggerId: trigger.id,
        workingDir: input.workingDir ?? null,
      });
      if (trigger.threadId)
        await this.store.tasks.addSubscription(created.id, trigger.threadId, "executor");
      const moved = await this.store.inbox.retarget(trigger.id, "router", created.id);
      if (
        moved === 0 &&
        !(await this.store.inbox.findByTargetTrigger(created.id, trigger.id))
      )
        throw new HttpError(409, "Router inbox item is missing for this goal");
      return created;
    });

    this.events.emit({
      scope: task.id,
      kind: "ingress",
      summary: input.text.slice(0, 120),
      payload: {
        triggerId: trigger.id,
        decision: result.decision,
        duplicate: false,
        taskCreated: true,
      },
    });
    return { ...result, taskId: task.id };
  }

  /** Route a handoff through the router; the downstream Task is created by RouterTools. */
  async createHandoffTask(input: {
    sourceTaskId: string;
    targetDefinition?: string;
    artifactIndex?: number;
    objective?: string;
  }): Promise<HandoffTaskResult> {
    return this.handoffService.requestHandoff({
      sourceTaskId: input.sourceTaskId,
      targetDefinition: input.targetDefinition,
      artifactIndex: input.artifactIndex,
      objective: input.objective,
      initiatedBy: "api",
    });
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
        summary: `${input.source}: ${input.preview.slice(0, 120)}`,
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
      console.error("[pump]", err);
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
