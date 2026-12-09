import type { App } from "../app.js";
import { LlmClient } from "../llm/client.js";
import { WATCHDOG_OWNER } from "../watchdog/index.js";

export type SelfCheckStatus = "ok" | "warning" | "error" | "skipped";

export interface SelfCheckItem {
  id: string;
  label: string;
  status: SelfCheckStatus;
  detail: string;
  error?: string;
  latencyMs?: number;
}

export interface SelfCheckReport {
  checkedAt: string;
  status: SelfCheckStatus;
  checks: SelfCheckItem[];
}

const PROBE_TIMEOUT_MS = 10_000;
const PROBE_CONCURRENCY = 3;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function redacted(app: App, error: unknown): string {
  return app.settings.redact(errorMessage(error));
}

async function measure<T>(fn: () => Promise<T>): Promise<{
  value?: T;
  error?: unknown;
  latencyMs: number;
}> {
  const started = Date.now();
  try {
    return { value: await fn(), latencyMs: Date.now() - started };
  } catch (error) {
    return { error, latencyMs: Date.now() - started };
  }
}

async function mapLimited<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await fn(items[index]!);
      }
    }),
  );
  return results;
}

async function databaseCheck(app: App): Promise<SelfCheckItem> {
  const probe = await measure(() => app.store.tasks.countActive());
  const target = `${app.config.database.provider} · ${app.paths.root}`;
  if (probe.error)
    return {
      id: "database",
      label: "Database",
      status: "error",
      detail: `Database unavailable (${target})`,
      error: redacted(app, probe.error),
      latencyMs: probe.latencyMs,
    };
  return {
    id: "database",
    label: "Database",
    status: "ok",
    detail: `Initialized · ${target}`,
    latencyMs: probe.latencyMs,
  };
}

async function providerChecks(app: App): Promise<SelfCheckItem[]> {
  const providers = app.settings.snapshot().providers;
  if (providers.length === 0)
    return [
      {
        id: "providers",
        label: "Model API",
        status: "warning",
        detail: "No model providers configured",
      },
    ];

  const probe = async (provider: (typeof providers)[number]): Promise<SelfCheckItem> => {
    const base = { id: `provider:${provider.id}`, label: `Model API · ${provider.name}` };
    const model = provider.models[0];
    if (!model)
      return { ...base, status: "warning", detail: "No model configured for this provider" };
    const started = Date.now();
    try {
      const secret = app.settings.provider(provider.id);
      const client = new LlmClient(
        {
          provider: provider.id,
          protocol: provider.protocol,
          baseUrl: provider.baseUrl,
          apiKey: secret.apiKey,
        },
        PROBE_TIMEOUT_MS,
      );
      await client.test(model);
      return {
        ...base,
        status: "ok",
        detail: `${model} · ${provider.protocol}`,
        latencyMs: Date.now() - started,
      };
    } catch (error) {
      return {
        ...base,
        status: "error",
        detail: `Probe failed for ${model}`,
        error: redacted(app, error),
        latencyMs: Date.now() - started,
      };
    }
  };
  return mapLimited(providers, PROBE_CONCURRENCY, probe);
}

async function routerCheck(app: App): Promise<SelfCheckItem> {
  const route = app.settings.routing.router;
  if (!route)
    return {
      id: "router",
      label: "Router",
      status: "warning",
      detail: "No router model configured",
    };
  const provider = app.settings
    .snapshot()
    .providers.find((p) => p.id === route.providerId);
  if (!provider)
    return {
      id: "router",
      label: "Router",
      status: "error",
      detail: `Router model references a missing provider (${route.providerId})`,
    };
  const probe = await measure(async () => {
    const [session, queued] = await Promise.all([
      app.store.sessions.getByOwner("router"),
      app.store.inbox.listPending("router"),
    ]);
    const active = session ? await app.store.runs.findActive(session.id) : null;
    return { opened: !!session, queued: queued.length, active: active ? 1 : 0 };
  });
  if (probe.error)
    return {
      id: "router",
      label: "Router",
      status: "error",
      detail: "Router state could not be read",
      error: redacted(app, probe.error),
      latencyMs: probe.latencyMs,
    };
  const { opened, queued, active } = probe.value!;
  return {
    id: "router",
    label: "Router",
    status: opened ? "ok" : "warning",
    detail: `${route.providerId} / ${route.model} · session ${opened ? "ready" : "not opened"} · queued ${queued} · active runs ${active}`,
    latencyMs: probe.latencyMs,
  };
}

async function workerCheck(app: App): Promise<SelfCheckItem> {
  const route = app.settings.routing.worker;
  const probe = await measure(() => app.enabledDefinitions());
  if (probe.error)
    return {
      id: "worker",
      label: "Worker",
      status: "error",
      detail: "Worker definitions could not be read",
      error: redacted(app, probe.error),
      latencyMs: probe.latencyMs,
    };
  if (!route)
    return {
      id: "worker",
      label: "Worker",
      status: "warning",
      detail: "No default worker model configured",
      latencyMs: probe.latencyMs,
    };
  const provider = app.settings
    .snapshot()
    .providers.find((p) => p.id === route.providerId);
  if (!provider)
    return {
      id: "worker",
      label: "Worker",
      status: "error",
      detail: `Worker model references a missing provider (${route.providerId})`,
      latencyMs: probe.latencyMs,
    };
  const definitions = probe.value!;
  if (definitions.length === 0)
    return {
      id: "worker",
      label: "Worker",
      status: "warning",
      detail: "No worker definitions enabled by team workers",
      latencyMs: probe.latencyMs,
    };
  return {
    id: "worker",
    label: "Worker",
    status: "ok",
    detail: `${definitions.length} definitions · ${route.providerId} / ${route.model} · engine ${app.engineMode}`,
    latencyMs: probe.latencyMs,
  };
}

/** Read-only per-definition worker health: profile route + open task state. */
async function workerDefinitionChecks(app: App): Promise<SelfCheckItem[]> {
  const definitionsProbe = await measure(() => app.enabledDefinitions());
  if (definitionsProbe.error)
    return [
      {
        id: "workers",
        label: "Workers",
        status: "error",
        detail: "Worker definitions could not be read",
        error: redacted(app, definitionsProbe.error),
        latencyMs: definitionsProbe.latencyMs,
      },
    ];
  const definitions = definitionsProbe.value!;
  if (definitions.length === 0) return [];

  const tasksProbe = await measure(() => app.store.tasks.listOpen());
  if (tasksProbe.error)
    return [
      {
        id: "workers",
        label: "Workers",
        status: "error",
        detail: "Worker task state could not be read",
        error: redacted(app, tasksProbe.error),
        latencyMs: tasksProbe.latencyMs,
      },
    ];
  const open = tasksProbe.value!;
  return mapLimited(definitions, PROBE_CONCURRENCY, async (definition): Promise<SelfCheckItem> => {
    const base = { id: `worker:${definition.id}`, label: `Worker · ${definition.id}` };
    let route;
    try {
      route = app.settings.resolveDefinition(definition);
    } catch {
      return {
        ...base,
        status: "warning",
        detail: `No model route configured for worker ${definition.id}`,
      };
    }
    const legacyProfile = !!app.settings.routing.profiles[definition.model];
    const probe = await measure(async () => {
      const tasks = open.filter((task) => task.definition.id === definition.id);
      return {
        provider: route.provider,
        model: route.routerModel,
        active: tasks.filter((task) => task.status === "active").length,
        queued: tasks.filter((task) => task.status !== "active").length,
      };
    });
    if (probe.error)
      return {
        ...base,
        status: "error",
        detail: `Model route unavailable for worker ${definition.id}`,
        error: redacted(app, probe.error),
        latencyMs: probe.latencyMs,
      };
    const { provider, model, active, queued } = probe.value!;
    return {
      ...base,
      status: "ok",
      detail: `${provider} / ${model} · ${legacyProfile ? "legacy profile" : "definition"} route · engine ${definition.agent_type ?? app.engineMode} · active ${active} · queued ${queued}`,
      latencyMs: probe.latencyMs,
    };
  });
}

async function watchdogCheck(app: App): Promise<SelfCheckItem> {
  const dedicated = !!app.settings.routing.watchdog;
  let route;
  try {
    route = app.settings.resolve("watchdog");
  } catch (error) {
    return {
      id: "watchdog",
      label: "Watchdog",
      status: "warning",
      detail: "No watchdog model configured",
      error: redacted(app, error),
    };
  }
  const provider = app.settings
    .snapshot()
    .providers.find((p) => p.id === route.provider);
  if (!provider)
    return {
      id: "watchdog",
      label: "Watchdog",
      status: "error",
      detail: `Watchdog model references a missing provider (${route.provider})`,
    };
  const probe = await measure(async () => {
    const [pending, events, session] = await Promise.all([
      app.store.inbox.listPending(WATCHDOG_OWNER),
      app.events.list(WATCHDOG_OWNER, 100),
      app.store.sessions.getByOwner(WATCHDOG_OWNER),
    ]);
    return {
      pending: pending.length,
      lastRunAt: events.find((e) => e.kind === "watchdog_run")?.createdAt ?? null,
      session: !!session,
    };
  });
  if (probe.error)
    return {
      id: "watchdog",
      label: "Watchdog",
      status: "error",
      detail: "Watchdog state could not be read",
      error: redacted(app, probe.error),
      latencyMs: probe.latencyMs,
    };
  const { pending, lastRunAt, session } = probe.value!;
  return {
    id: "watchdog",
    label: "Watchdog",
    status: "ok",
    detail: `${route.routerModel} · ${dedicated ? "dedicated route" : "inherits router"} · agent ${app.watchdogAgentType} · pending ${pending} · last run ${lastRunAt ?? "never"} · session ${session ? "ready" : "not opened"}`,
    latencyMs: probe.latencyMs,
  };
}

async function schedulerCheck(app: App): Promise<SelfCheckItem> {
  const probe = await measure(async () => {
    const [schedules, running] = await Promise.all([
      app.store.schedules.list(),
      app.store.scheduleOccurrences.listRunning(),
    ]);
    return {
      total: schedules.length,
      enabled: schedules.filter((s) => s.enabled).length,
      running: running.length,
    };
  });
  if (probe.error)
    return {
      id: "scheduler",
      label: "Scheduler",
      status: "error",
      detail: "Scheduler state could not be read",
      error: redacted(app, probe.error),
      latencyMs: probe.latencyMs,
    };
  const { total, enabled, running } = probe.value!;
  return {
    id: "scheduler",
    label: "Scheduler",
    status: "ok",
    detail: `${enabled} enabled / ${total} total · ${running} running`,
    latencyMs: probe.latencyMs,
  };
}

/** Read-only per-server MCP health: connection state and discovered tools. */
async function mcpChecks(app: App): Promise<SelfCheckItem[]> {
  const probe = await measure(async () => {
    await app.mcp.initialize();
    return app.mcp.listServers();
  });
  if (probe.error)
    return [
      {
        id: "mcp",
        label: "MCP",
        status: "error",
        detail: "MCP server state could not be read",
        error: redacted(app, probe.error),
        latencyMs: probe.latencyMs,
      },
    ];
  const views = new Map(probe.value!.map((view) => [view.name, view]));
  const servers = app.mcpRegistry.all();
  if (servers.length === 0)
    return [
      {
        id: "mcp",
        label: "MCP",
        status: "skipped",
        detail: "No MCP servers configured",
        latencyMs: probe.latencyMs,
      },
    ];
  return servers.map((server): SelfCheckItem => {
    const base = { id: `mcp:${server.name}`, label: `MCP · ${server.name}` };
    const transport = server.transport.type;
    const view = views.get(server.name);
    if (!server.enabled)
      return {
        ...base,
        status: "skipped",
        detail: `${transport} · disabled`,
        latencyMs: probe.latencyMs,
      };
    if (view?.status === "failed")
      return {
        ...base,
        status: "error",
        detail: `${transport} · connection failed`,
        ...(view.error ? { error: redacted(app, view.error) } : {}),
        latencyMs: probe.latencyMs,
      };
    if (!view || view.status === "pending")
      return {
        ...base,
        status: "warning",
        detail: `${transport} · not initialized`,
        latencyMs: probe.latencyMs,
      };
    return {
      ...base,
      status: "ok",
      detail: `${transport} · ${view.tools.length} tools discovered`,
      latencyMs: probe.latencyMs,
    };
  });
}

function overallStatus(checks: readonly SelfCheckItem[]): SelfCheckStatus {
  if (checks.some((check) => check.status === "error")) return "error";
  if (checks.some((check) => check.status === "warning")) return "warning";
  if (checks.every((check) => check.status === "skipped")) return "skipped";
  return "ok";
}

/** Read-only diagnostics; never mutates settings, tasks or schedules. */
export async function runSelfCheck(app: App): Promise<SelfCheckReport> {
  const [database, providers, router, worker, workerDefinitions, watchdog, scheduler, mcp] =
    await Promise.all([
      databaseCheck(app),
      providerChecks(app),
      routerCheck(app),
      workerCheck(app),
      workerDefinitionChecks(app),
      watchdogCheck(app),
      schedulerCheck(app),
      mcpChecks(app),
    ]);
  const checks = [
    database,
    ...providers,
    router,
    worker,
    ...workerDefinitions,
    watchdog,
    scheduler,
    ...mcp,
  ];
  return {
    checkedAt: new Date().toISOString(),
    status: overallStatus(checks),
    checks,
  };
}
