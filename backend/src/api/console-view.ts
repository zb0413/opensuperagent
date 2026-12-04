import type { App } from "../app.js";
import type { Task, TaskStatus } from "../types.js";
import { currentClient } from "../storage/client.js";
import { listScheduleViews } from "./schedule-view.js";
import { WATCHDOG_OWNER, WATCHDOG_SOURCE } from "../watchdog/index.js";
import { activeVmCount } from "../execution/agentos/index.js";

type TaskView = Task & { source: string; runCount: number };
type TaskGraphEdge = {
  id: string;
  source: string;
  target: string;
  kind: "parent" | "source";
};

const STATUS_GROUPS: Record<string, TaskStatus[]> = {
  all: [],
  open: ["pending", "active", "waiting"],
  waiting: ["waiting"],
  completed: ["completed"],
  failed: ["failed", "cancelled"],
  pending: ["pending"],
  active: ["active"],
  cancelled: ["cancelled"],
};

interface RunView {
  id: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  inputs: Array<{
    id: string;
    source: string;
    preview: string;
    steer: number;
    threadId: string | null;
    createdAt: string;
  }>;
  actions: Awaited<ReturnType<App["store"]["toolActions"]["listByRun"]>>;
}

/** Read models for the console. All relationships come from durable records. */
export class ConsoleView {
  constructor(private readonly app: App) {}

  async overview() {
    const { store, config } = this.app;
    const db = currentClient();

    const tasks = await store.tasks.list();
    const taskViews = await this.taskViews(tasks);

    const grouped = await db.trigger.groupBy({
      by: ["source"],
      _count: { _all: true },
      _max: { createdAt: true },
    });
    const sourceCounts = grouped.map((g) => ({
      source: g.source,
      count: g._count._all,
      lastAt: g._max.createdAt ?? null,
    }));
    const watchdogSource =
      sourceCounts.find((s) => s.source === WATCHDOG_OWNER) ?? {
        source: WATCHDOG_OWNER,
        count: 0,
        lastAt: null,
      };

    const feishu = this.app.feishuConnection.snapshot();
    const sources = [
      ...new Set([
        "console",
        "feishu",
        "github",
        "webhook",
        ...config.sources.map((s) => s.source),
        ...sourceCounts.map((s) => s.source),
      ]),
    ]
      .filter((s) => s !== "system")
      .map((id) => ({
        id,
        configured:
          id === "console" ||
          (id === "github" || id === "feishu" || id === "webhook"
            ? this.app.settings.adapters[id].enabled
            : config.sources.some((s) => s.source === id)),
        transport:
          id === "feishu" && feishu.enabled && feishu.mode === "websocket"
            ? feishu.state === "connected"
              ? "available"
              : feishu.state
            : id === "console" ||
                ((id === "github" || id === "feishu" || id === "webhook") &&
                  this.app.settings.adapters[id].enabled)
              ? "available"
              : "disabled",
        implemented: ["console", "github", "feishu", "webhook"].includes(id),
        ...(id === "feishu"
          ? { receiveMode: feishu.mode, connectionState: feishu.state }
          : {}),
        count: sourceCounts.find((s) => s.source === id)?.count ?? 0,
        lastAt: sourceCounts.find((s) => s.source === id)?.lastAt ?? null,
      }));

    const routerRuns = await this.runs("router");
    const [
      inboxPending,
      skills,
      definitions,
      runCount,
      events,
      routerEvents,
      watchdogPending,
      watchdogEvents,
      scheduleViews,
      runningOccurrences,
    ] = await Promise.all([
      store.inbox.listPending("router"),
      store.catalog.listSkills(),
      this.app.enabledDefinitions(),
      db.run.count(),
      this.app.events.list(undefined, 100),
      this.app.events.list("router", 100),
      store.inbox.listPending(WATCHDOG_OWNER),
      this.app.events.list(WATCHDOG_OWNER, 100),
      listScheduleViews(store),
      store.scheduleOccurrences.listRunning(),
    ]);
    const enabledSchedules = scheduleViews.filter((s) => s.enabled);
    const nextRunAt =
      enabledSchedules
        .map((s) => s.nextRunAt)
        .filter((value): value is string => Boolean(value))
        .sort()[0] ?? null;
    const sandboxConfig = config.execution.sandbox;
    const activeVms = activeVmCount();
    const definitionViews = definitions.map((definition) => {
      try {
        const route = this.app.settings.resolveDefinition(definition);
        return {
          ...definition,
          resolvedModel: route.workerModel,
          resolvedProvider: this.app.settings.provider(route.provider).name,
        };
      } catch {
        return definition;
      }
    });

    return {
      tasks: taskViews,
      definitions: definitionViews,
      skills,
      sources,
      router: {
        model: this.app.settings.routing.router
          ? `${this.app.settings.routing.router.providerId} / ${this.app.settings.routing.router.model}`
          : (config.router.model ?? config.models.router),
        instructions: config.router.instructions,
        runs: routerRuns,
        queued: inboxPending.length,
        active: routerRuns.some(
          (r) => r.status === "pending" || r.status === "submitted",
        ),
        journal: routerEvents,
      },
      watchdog: {
        active: watchdogPending.length > 0,
        pending: watchdogPending.length,
        lastRunAt:
          watchdogEvents.find((event) => event.kind === "watchdog_run")?.createdAt ??
          null,
        messageCount: watchdogSource.count,
        lastMessageAt: watchdogSource.lastAt,
        agentType: this.app.watchdogAgentType,
        stallAfterSec: config.supervisor.stall_after_sec,
      },
      sandbox: {
        active: activeVms > 0,
        provider: sandboxConfig.provider,
        activeVms,
        failClosed: sandboxConfig.failClosed,
        vmRoot: sandboxConfig.vmRoot,
      },
      scheduler: {
        active: enabledSchedules.length > 0,
        enabled: enabledSchedules.length,
        total: scheduleViews.length,
        running: runningOccurrences.length,
        nextRunAt,
      },
      events,
      stats: {
        total: taskViews.length,
        active: taskViews.filter((t) => t.status === "active").length,
        open: taskViews.filter((t) => !store.tasks.isTerminal(t.status)).length,
        completed: taskViews.filter((t) => t.status === "completed").length,
        capacity: config.instance.max_active_tasks,
        runs: runCount,
        messages: sourceCounts
          .filter((s) => s.source !== "system")
          .reduce((n, s) => n + s.count, 0),
      },
      agent: this.app.agentMode,
      generatedAt: new Date().toISOString(),
    };
  }

  private async taskViews(tasks: Task[]): Promise<TaskView[]> {
    if (!tasks.length) return [];
    const sessions = await currentClient().session.findMany({
      include: { _count: { select: { runs: true } } },
    });
    const runCounts = new Map(sessions.map((s) => [s.owner, s._count.runs]));
    const triggers = await Promise.all(
      tasks.map((task) => this.app.store.triggers.get(task.originTriggerId)),
    );
    return tasks.map((task, i) => ({
      ...task,
      source: triggers[i]?.source ?? "console",
      runCount: runCounts.get(task.id) ?? 0,
    }));
  }

  async taskList(params: {
    status?: string;
    q?: string;
    source?: string;
    worker?: string;
    offset: number;
    limit: number;
  }) {
    const originTriggerIds = params.source
      ? (
          await currentClient().trigger.findMany({
            where: { source: params.source },
            select: { id: true },
          })
        ).map((trigger) => trigger.id)
      : undefined;
    const base = {
      q: params.q,
      worker: params.worker,
      originTriggerIds,
      caseInsensitive: this.app.config.database.provider === "postgresql",
    };
    const statuses = STATUS_GROUPS[params.status ?? "all"] ?? [];
    const page = await this.app.store.tasks.query({
      ...base,
      statuses: statuses.length ? statuses : undefined,
      offset: params.offset,
      limit: params.limit,
    });
    const countKeys = ["all", "open", "waiting", "completed", "failed"] as const;
    const counted = await Promise.all(
      countKeys.map((key) => {
        const group = STATUS_GROUPS[key]!;
        return this.app.store.tasks.query({
          ...base,
          statuses: group.length ? group : undefined,
          offset: 0,
          limit: 1,
        });
      }),
    );
    return {
      tasks: await this.taskViews(page.tasks),
      total: page.total,
      offset: params.offset,
      limit: params.limit,
      counts: Object.fromEntries(
        countKeys.map((key, i) => [key, counted[i]!.total]),
      ) as Record<string, number>,
    };
  }

  /** Relation graph. With an id, returns every ancestor and descendant of it. */
  async taskGraph(taskId?: string) {
    const tasks = await this.app.store.tasks.listAll();
    const byId = new Map(tasks.map((task) => [task.id, task]));
    if (taskId && !byId.has(taskId)) return null;

    const children = new Map<string, Task[]>();
    for (const task of tasks) {
      if (!task.parentTaskId || !byId.has(task.parentTaskId)) continue;
      const siblings = children.get(task.parentTaskId) ?? [];
      siblings.push(task);
      children.set(task.parentTaskId, siblings);
    }

    let visible = tasks;
    if (taskId) {
      const related = new Set<string>([taskId]);
      const ancestors = [taskId];
      const seenUp = new Set<string>();
      while (ancestors.length) {
        const id = ancestors.shift()!;
        if (seenUp.has(id)) continue;
        seenUp.add(id);
        const parent = byId.get(id)?.parentTaskId;
        if (parent && byId.has(parent) && !related.has(parent)) {
          related.add(parent);
          ancestors.push(parent);
        }
      }
      const descendants = [taskId];
      while (descendants.length) {
        const id = descendants.shift()!;
        for (const child of children.get(id) ?? []) {
          if (related.has(child.id)) continue;
          related.add(child.id);
          descendants.push(child.id);
        }
      }
      visible = tasks.filter((task) => related.has(task.id));
    }

    const visibleIds = new Set(visible.map((task) => task.id));
    const edges: TaskGraphEdge[] = [];
    for (const task of visible) {
      if (task.parentTaskId && visibleIds.has(task.parentTaskId)) {
        edges.push({
          id: `parent-${task.parentTaskId}-${task.id}`,
          source: task.parentTaskId,
          target: task.id,
          kind: "parent",
        });
      } else if (
        task.sourceTaskId &&
        task.sourceTaskId !== task.parentTaskId &&
        visibleIds.has(task.sourceTaskId)
      ) {
        edges.push({
          id: `source-${task.sourceTaskId}-${task.id}`,
          source: task.sourceTaskId,
          target: task.id,
          kind: "source",
        });
      }
    }
    const depthOf = (task: Task): number => {
      let depth = 0;
      let current = task;
      const seen = new Set([task.id]);
      while (current.parentTaskId && !seen.has(current.parentTaskId)) {
        const parent = byId.get(current.parentTaskId);
        if (!parent) break;
        seen.add(parent.id);
        current = parent;
        depth += 1;
      }
      return depth;
    };
    const focusDepth = taskId ? depthOf(byId.get(taskId)!) : 0;
    const views = await this.taskViews(visible);
    return {
      nodes: views.map((task) => ({
        id: task.id,
        task,
        depth: depthOf(task) - focusDepth,
      })),
      edges,
      focusId: taskId ?? null,
    };
  }

  async runs(owner: string): Promise<RunView[]> {
    const session = await this.app.store.sessions.getByOwner(owner);
    if (!session) return [];
    const records = await currentClient().run.findMany({
      where: { sessionId: session.id },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true, status: true, createdAt: true, updatedAt: true },
    });
    return Promise.all(
      records.map(async (run) => ({
        ...run,
        inputs: await this.inputs(run.id),
        actions: await this.app.store.toolActions.listByRun(run.id),
      })),
    );
  }

  private async inputs(runId: string): Promise<RunView["inputs"]> {
    const items = await currentClient().inbox.findMany({
      where: { runId },
      orderBy: { createdAt: "asc" },
      include: { trigger: true },
    });
    return items.map((item) => ({
      id: item.trigger.id,
      source: item.trigger.source,
      preview: item.trigger.preview,
      steer: item.steer,
      threadId: item.trigger.threadId,
      createdAt: item.trigger.createdAt,
    }));
  }

  async routerRun(id: string) {
    const run = await this.app.store.runs.get(id);
    const session = await this.app.store.sessions.getByOwner("router");
    if (!run || run.sessionId !== session?.id) return null;

    const allEvents = await this.app.events.list("router", 500);
    const journal = allEvents.filter((event) => {
      const payload = event.payload as { runId?: string } | null;
      return payload?.runId === id;
    });

    const argumentsByCall = new Map<string, Record<string, unknown>>();
    for (const event of journal) {
      if (
        event.kind !== "tool" ||
        !event.payload ||
        typeof event.payload !== "object"
      )
        continue;
      const payload = event.payload as Record<string, unknown>;
      if (
        typeof payload.toolCallId === "string" &&
        payload.args &&
        typeof payload.args === "object" &&
        !Array.isArray(payload.args)
      )
        argumentsByCall.set(
          payload.toolCallId,
          payload.args as Record<string, unknown>,
        );
    }
    const actions = [];
    for (const action of await this.app.store.toolActions.listByRun(id)) {
      const result =
        action.result && typeof action.result === "object"
          ? (action.result as Record<string, unknown>)
          : {};
      let replyText: string | null = null;
      if (action.tool === "reply" && typeof result.deliveryId === "string") {
        const delivery = await this.app.store.deliveries.get(result.deliveryId);
        replyText = delivery?.content ?? null;
      }
      actions.push({
        ...action,
        args: argumentsByCall.get(action.toolCallId) ?? null,
        replyText,
      });
    }
    const prompt = journal.find((event) => event.kind === "prompt")?.payload as
      | { resolvedModel?: { provider?: unknown; id?: unknown } }
      | null
      | undefined;
    const resolved = prompt?.resolvedModel;
    const model =
      typeof resolved?.provider === "string" && typeof resolved.id === "string"
        ? { provider: resolved.provider, model: resolved.id }
        : null;
    return {
      ...run,
      inputs: await this.inputs(id),
      actions,
      journal,
      model,
    };
  }

  async taskFlow(id: string) {
    const task = await this.app.store.tasks.get(id);
    if (!task) return null;
    const { store } = this.app;
    const origin = await store.triggers.get(task.originTriggerId);
    const taskRuns = await this.runs(id);
    const deliveryIds = new Set(
      taskRuns
        .flatMap((run) => run.actions)
        .map((a) => (a.result as { deliveryId?: string } | null)?.deliveryId)
        .filter(Boolean),
    );
    const routerRuns = (await this.runs("router")).filter((run) =>
      run.actions.some((action) => {
        const result = action.result as { taskId?: string } | null;
        return result?.taskId === id;
      }),
    );
    const db = currentClient();
    const [subscriptions, operations, deliveries, journal] = await Promise.all([
      db.subscription.findMany({
        where: { taskId: id },
        select: { threadId: true },
      }),
      db.operation.findMany({
        where: { taskId: id },
        orderBy: { createdAt: "asc" },
        select: { id: true },
      }),
      Promise.all([...deliveryIds].map((d) => store.deliveries.get(d!))),
      this.app.events.list(id, 300),
    ]);
    return {
      task,
      origin,
      lineage: await store.tasks.listByTraceId(task.traceId),
      runs: taskRuns,
      routerRuns,
      journal,
      subscriptions,
      operations: await Promise.all(
        operations.map((r) => store.operations.get(r.id)),
      ),
      deliveries: deliveries.filter(Boolean),
    };
  }

  async messages(source?: string, offset = 0, query = "") {
    const db = currentClient();
    const term = query.trim();
    const where = {
      ...(source
        ? { source }
        : { source: { notIn: ["system", WATCHDOG_SOURCE] } }),
      ...(term
        ? {
            OR: [
              { preview: { contains: term } },
              { externalId: { contains: term } },
              { threadId: { contains: term } },
              { actorId: { contains: term } },
              { id: { contains: term } },
            ],
          }
        : {}),
    };
    const [triggers, total] = await Promise.all([
      db.trigger.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 100,
        skip: offset,
      }),
      db.trigger.count({ where }),
    ]);
    const messages = await Promise.all(
      triggers.map(async (trigger) => {
        const inboxItems = await currentClient().inbox.findMany({
          where: { triggerId: trigger.id },
          orderBy: { createdAt: "asc" },
          select: { target: true, status: true, runId: true },
        });
        return {
          ...trigger,
          routes: inboxItems.map((i) => ({
            target: i.target,
            status: i.status,
            runId: i.runId,
          })),
        };
      }),
    );
    return { total, messages };
  }
}
