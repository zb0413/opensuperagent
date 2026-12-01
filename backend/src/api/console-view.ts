import type { App } from "../app.js";
import { currentClient } from "../storage/client.js";
import { listScheduleViews } from "./schedule-view.js";
import { WATCHDOG_OWNER } from "../watchdog/index.js";
import { activeVmCount } from "../execution/agentos/index.js";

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

    const sessionsWithCounts = await db.session.findMany({
      include: { _count: { select: { runs: true } } },
    });
    const runCounts = new Map(
      sessionsWithCounts.map((s) => [s.owner, s._count.runs]),
    );

    const tasks = await store.tasks.list();
    const triggers = await Promise.all(
      tasks.map((t) => store.triggers.get(t.originTriggerId)),
    );
    const taskViews = tasks.map((task, i) => ({
      ...task,
      source: triggers[i]?.source ?? "console",
      runCount: runCounts.get(task.id) ?? 0,
    }));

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

    return {
      tasks: taskViews,
      definitions,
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

  async messages(source?: string, offset = 0) {
    const db = currentClient();
    const [triggers, total] = await Promise.all([
      db.trigger.findMany({
        where: {
          ...(source ? { source } : { source: { not: "system" } }),
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 100,
        skip: offset,
      }),
      db.trigger.count({
        where: source ? { source } : { source: { not: "system" } },
      }),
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
