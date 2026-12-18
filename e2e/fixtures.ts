import { expect, test as base, type Request } from "@playwright/test";
import type {
  InboundMessage,
  JournalEvent,
  McpServerView,
  MemoryInput,
  Overview,
  RuntimeSettings,
  SelfCheckReport,
  Task,
  TaskFlow,
  WorkerDefinition,
} from "../frontend/src/api";
import { ChatState } from "./mocks/aichat-state";
import { MemoryState } from "./mocks/memory-state";
import { ScheduleState } from "./mocks/schedule-state";

const updatedAt = "2026-01-02T10:00:00.000Z";

const worker: WorkerDefinition = {
  id: "backend",
  description: "Backend engineer",
  systemPrompt: "",
  model: "test-model",
  tools: [],
  skills: [],
};

const qaWorker: WorkerDefinition = {
  ...worker,
  id: "qa",
  description: "Quality engineer",
};

const docsWorker: WorkerDefinition = {
  ...worker,
  id: "docs",
  description: "Documentation writer",
};

const task: Task = {
  id: "task-e2e-0001",
  objective: "Refactor the login service",
  definition: worker,
  originTriggerId: "trigger-e2e-0001",
  workspacePath: "/workspace/task-e2e-0001",
  branch: null,
  status: "active",
  result: null,
  createdAt: "2026-01-02T09:00:00.000Z",
  updatedAt,
  source: "console",
  runCount: 1,
};

const event: JournalEvent = {
  id: "event-e2e-0001",
  scope: "task",
  kind: "task",
  summary: "Task created",
  payload: null,
  createdAt: updatedAt,
};

const toolCallEvent: JournalEvent = {
  id: "event-e2e-0002",
  scope: "task-e2e-0001",
  kind: "tool",
  summary: "read_file",
  payload: {
    runId: "run-e2e-0001",
    toolCallId: "call-e2e-0001",
    args: { path: "src/auth/login.ts" },
  },
  createdAt: updatedAt,
};

const toolResultEvent: JournalEvent = {
  id: "event-e2e-0003",
  scope: "task-e2e-0001",
  kind: "tool_result",
  summary: "read_file → Read 120 lines",
  payload: {
    runId: "run-e2e-0001",
    toolCallId: "call-e2e-0001",
    isError: false,
    result: { content: "export async function login() {}", lines: 120 },
  },
  createdAt: updatedAt,
};

export const overviewFixture: Overview = {
  tasks: [task],
  definitions: [worker, qaWorker, docsWorker],
  teams: [
    {
      id: "developer",
      description: "Developer team",
      routingPrompt: "Developer team",
      triage: "backend",
      workers: ["backend", "qa"],
    },
  ],
  skills: [{ name: "testing", description: "Testing skill", updatedAt }],
  sources: [
    {
      id: "console",
      configured: true,
      transport: "local",
      count: 1,
      lastAt: updatedAt,
    },
  ],
  runtimeComponents: {
    watchdog: {
      active: true,
      pending: 0,
      processed: 0,
      messageCount: 0,
      lastMessageAt: null,
    },
    router: {
      active: true,
      pending: 1,
      processed: 2,
      messageCount: 3,
      lastMessageAt: updatedAt,
    },
    handoff: {
      active: false,
      pending: 0,
      processed: 1,
      messageCount: 1,
      lastMessageAt: updatedAt,
    },
    delivery: {
      active: false,
      pending: 0,
      processed: 1,
      messageCount: 1,
      lastMessageAt: updatedAt,
    },
  },
  inbox: {
    total: 2,
    pending: 1,
    accepted: 0,
    done: 1,
    cancelled: 0,
    observed: 0,
    items: [
      {
        id: "inb-e2e-0001",
        target: "router",
        triggerId: "trigger-e2e-0001",
        source: "console",
        preview: "Refactor the login service",
        actorId: null,
        threadId: null,
        externalId: "console-e2e-0001",
        status: "pending",
        mode: "execute",
        steer: false,
        runId: null,
        createdAt: updatedAt,
      },
      {
        id: "inb-e2e-0002",
        target: task.id,
        triggerId: "trigger-e2e-0002",
        source: "github",
        preview: "Review pull request #42",
        actorId: "octocat",
        threadId: "issue-42",
        externalId: "github-e2e-0002",
        status: "done",
        mode: "execute",
        steer: false,
        runId: null,
        createdAt: updatedAt,
      },
    ],
  },
  router: {
    model: "router-model",
    instructions: "",
    runs: [],
    queued: 0,
    active: true,
    journal: [event],
  },
  watchdog: {
    active: true,
    pending: 0,
    lastRunAt: null,
    messageCount: 0,
    lastMessageAt: null,
    agentType: "pizza",
    stallAfterSec: 1800,
  },
  sandbox: {
    active: true,
    provider: "agentos",
    activeVms: 1,
    failClosed: true,
    vmRoot: "/home/agentos",
  },
  scheduler: {
    active: true,
    enabled: 1,
    total: 1,
    running: 0,
    nextRunAt: null,
  },
  events: [event],
  mcpServers: [
    {
      name: "demo",
      description: "Demo MCP server",
      enabled: true,
      status: "connected",
      transport: { type: "stdio", command: "demo-mcp", args: ["--serve"], hasEnv: false },
      tools: [
        {
          server: "demo",
          name: "search",
          exposedName: "mcp__demo__search",
          description: "Search the workspace",
          inputSchema: {
            type: "object",
            properties: { query: { type: "string" }, limit: { type: "number" } },
          },
        },
      ],
    },
  ],
  agent: "pizza",
  generatedAt: updatedAt,
  stats: {
    total: 1,
    active: 1,
    open: 1,
    completed: 0,
    capacity: 2,
    runs: 1,
    messages: 0,
  },
};

const mcpServersFixture: McpServerView[] = [
  {
    name: "demo",
    description: "Demo MCP server",
    enabled: true,
    status: "connected",
    transport: { type: "stdio", command: "demo-mcp", args: ["--serve"], hasEnv: false },
    tools: [
      {
        server: "demo",
        name: "search",
        exposedName: "mcp__demo__search",
        description: "Search the workspace",
        inputSchema: {
          type: "object",
          properties: { query: { type: "string" }, limit: { type: "number" } },
        },
      },
    ],
  },
];

const settingsFixture: RuntimeSettings = {
  revision: 1,
  providers: [],
  routing: { router: null, worker: null, watchdog: null, profiles: {} },
  adapters: { github: {}, feishu: {}, webhook: {} },
};

const selfCheckFixture: SelfCheckReport = {
  checkedAt: updatedAt,
  status: "ok",
  checks: [
    {
      id: "mcp:demo",
      label: "MCP · demo",
      status: "ok",
      detail: "stdio · 1 tools discovered",
    },
  ],
};

const origin: InboundMessage = {
  id: "message-e2e-0001",
  source: "console",
  preview: "Refactor the login service",
  status: "received",
  threadId: null,
  actorId: "user",
  externalId: task.originTriggerId,
  createdAt: task.createdAt,
  routes: [],
};

const routerMessage: InboundMessage = {
  id: "message-e2e-router",
  source: "console",
  preview: "Route this request",
  status: "routed",
  threadId: "console:router",
  actorId: "user",
  externalId: "router-1",
  createdAt: updatedAt,
  routes: [
    { target: "router", status: "done", runId: null, kind: "router" },
    {
      target: task.id,
      status: "active",
      runId: null,
      kind: "worker",
      workerId: worker.id,
    },
  ],
};

const handoffMessage: InboundMessage = {
  id: "message-e2e-handoff",
  source: "handoff",
  preview: "Handoff to coder",
  status: "routed",
  threadId: null,
  actorId: "worker",
  externalId: "handoff-1",
  createdAt: updatedAt,
  routes: [{ target: "router", status: "done", runId: null, kind: "router" }],
};

const deliveryMessage: InboundMessage = {
  id: "message-e2e-delivery",
  source: "delivery",
  preview: "Reply sent",
  status: "sent",
  threadId: null,
  actorId: "console",
  externalId: "ext-1",
  createdAt: updatedAt,
  routes: [
    {
      target: "console",
      status: "sent",
      runId: null,
      kind: "status",
      label: "console:console",
    },
  ],
};

const messagesBySource: Record<string, InboundMessage[]> = {
  "": [origin],
  console: [origin],
  router: [routerMessage],
  handoff: [handoffMessage],
  delivery: [deliveryMessage],
};

const taskFlowFixture: TaskFlow = {
  task,
  origin,
  runs: [],
  routerRuns: [],
  journal: [event, toolCallEvent, toolResultEvent],
  subscriptions: [],
  operations: [],
  deliveries: [
    {
      id: "delivery-e2e-0001",
      channel: "console",
      target: "console",
      content: "The refactor plan is ready.",
      status: "sent",
      createdAt: updatedAt,
    },
  ],
};

export interface MockApiFixture {
  chat: ChatState;
  schedules: ScheduleState;
  memories: MemoryState;
}

function requestBody(request: Request): Record<string, any> {
  try {
    return request.postDataJSON() as Record<string, any>;
  } catch {
    return {};
  }
}

function localToday(): string {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

const statusGroups: Record<string, string[]> = {
  all: [],
  open: ["pending", "active", "waiting"],
  waiting: ["waiting"],
  completed: ["completed"],
  failed: ["failed", "cancelled"],
  pending: ["pending"],
  active: ["active"],
  cancelled: ["cancelled"],
};

function matchesStatus(task: Task, status: string): boolean {
  const group = statusGroups[status] ?? [];
  return !group.length || group.includes(task.status);
}

function relationGraph(focusId: string | null) {
  const base = "task-e2e-0001";
  const make = (
    id: string,
    objective: string,
    parentTaskId: string | null,
    status: Task["status"],
    depth: number,
  ) => ({
    id,
    objective,
    parentTaskId,
    sourceTaskId: parentTaskId ? base : null,
    traceId: base,
    handoffTriggerId: null,
    status,
    depth,
    task: {
      ...task,
      id,
      objective,
      parentTaskId,
      sourceTaskId: parentTaskId ? base : null,
      traceId: base,
      handoffTriggerId: null,
      status,
    } satisfies Task,
  });
  const chain = [
    make(base, "Gather requirements", null, "completed", 0),
    make("task-e2e-0101", "Implement the service", base, "active", 1),
    make("task-e2e-0102", "Verify the release", "task-e2e-0101", "pending", 2),
    make("task-e2e-0103", "Research alternatives", null, "completed", 0),
  ];
  const byId = new Map(chain.map((node) => [node.id, node]));
  const related = new Set<string>();
  const addUp = (id: string) => {
    if (related.has(id)) return;
    const node = byId.get(id);
    if (!node) return;
    related.add(id);
    if (node.parentTaskId) addUp(node.parentTaskId);
  };
  const addDown = (id: string) => {
    related.add(id);
    for (const child of chain.filter((candidate) => candidate.parentTaskId === id))
      addDown(child.id);
  };
  if (focusId) {
    addUp(focusId);
    addDown(focusId);
  }
  const nodes = focusId ? chain.filter((node) => related.has(node.id)) : chain;
  const focusDepth = chain.find((node) => node.id === focusId)?.depth ?? 0;
  const ids = new Set(nodes.map((node) => node.id));
  return {
    focusId,
    nodes: nodes.map((node) => ({
      id: node.id,
      task: node.task,
      depth: node.depth - focusDepth,
    })),
    edges: chain
      .filter((node) => node.parentTaskId && ids.has(node.id) && ids.has(node.parentTaskId))
      .map((node) => ({
        id: `parent-${node.parentTaskId}-${node.id}`,
        source: node.parentTaskId!,
        target: node.id,
        kind: "parent" as const,
      })),
  };
}

export const test = base.extend<{ mockApi: MockApiFixture }>({
  mockApi: [
    async ({ context, page }, use) => {
      const chat = new ChatState(overviewFixture, taskFlowFixture);
      const schedules = new ScheduleState(chat, localToday());
      const memories = new MemoryState();

      await context.addInitScript(() => {
        localStorage.setItem("opensuperagent.language", "en");
      });

      await page.route("**/api/**", async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        const pathname = url.pathname;
        const method = request.method();
        const body = requestBody(request);

        if (pathname === "/api/events") {
          await route.fulfill({
            status: 200,
            contentType: "text/event-stream",
            body: "event: ready\ndata: {}\n\n",
          });
          return;
        }
        if (pathname === "/api/overview") {
          const overview = chat.overview();
          await route.fulfill({
            json: { ...overview, scheduler: { ...overview.scheduler, ...schedules.stats() } },
          });
          return;
        }
        if (pathname === "/api/mcp/servers") {
          await route.fulfill({ json: { servers: mcpServersFixture } });
          return;
        }
        if (pathname === "/api/settings") {
          await route.fulfill({ json: settingsFixture });
          return;
        }
        if (pathname === "/api/system") {
          await route.fulfill({
            json: {
              dataRoot: "/workspace",
              listen: "127.0.0.1:7420",
              maxActiveTasks: 2,
              activeTasks: 1,
              openTasks: 1,
              unknownOps: 0,
              pendingDeliveries: 0,
              definitions: 3,
              skills: 1,
              agent: "pizza",
            },
          });
          return;
        }
        if (pathname === "/api/system/self-check") {
          await route.fulfill({ json: selfCheckFixture });
          return;
        }
        if (pathname === "/api/messages" && method === "GET") {
          const source = url.searchParams.get("source") ?? "";
          const query = (url.searchParams.get("query") ?? "").toLowerCase();
          const offset = Math.max(0, Number(url.searchParams.get("offset") ?? 0) || 0);
          const matched = (messagesBySource[source] ?? []).filter((message) =>
            !query ||
            `${message.id} ${message.preview} ${message.externalId} ${message.actorId ?? ""}`
              .toLowerCase()
              .includes(query),
          );
          await route.fulfill({
            json: {
              total: matched.length,
              messages: matched.slice(offset, offset + 100),
            },
          });
          return;
        }
        if (pathname === "/api/tasks") {
          if (method === "POST") {
            await route.fulfill({ json: chat.queueGoal(String(body.text ?? "")) });
          } else {
            const tasks = chat.listTasks();
            const traceId = url.searchParams.get("traceId");
            if (traceId) {
              await route.fulfill({ json: { tasks, total: tasks.length, offset: 0, limit: tasks.length, counts: {} } });
              return;
            }
            const q = (url.searchParams.get("q") ?? "").toLowerCase();
            const status = url.searchParams.get("status") ?? "all";
            const source = url.searchParams.get("source") ?? "";
            const worker = url.searchParams.get("worker") ?? "";
            const offset = Math.max(0, Number(url.searchParams.get("offset") ?? 0) || 0);
            const limit = Math.max(1, Number(url.searchParams.get("limit") ?? 20) || 20);
            const matches = (task: Task, withStatus = true) =>
              (!q || `${task.id} ${task.objective}`.toLowerCase().includes(q)) &&
              (!withStatus || matchesStatus(task, status)) &&
              (!source || task.source === source) &&
              (!worker || task.definition.id === worker);
            const matched = tasks.filter((task) => matches(task));
            const counts = Object.fromEntries(
              Object.keys(statusGroups)
                .slice(0, 5)
                .map((key) => [
                  key,
                  tasks.filter((task) => matches(task, false) && matchesStatus(task, key)).length,
                ]),
            );
            await route.fulfill({
              json: {
                tasks: matched.slice(offset, offset + limit),
                total: matched.length,
                offset,
                limit,
                counts,
              },
            });
          }
          return;
        }
        if (pathname === "/api/tasks/graph" && method === "GET") {
          await route.fulfill({ json: relationGraph(null) });
          return;
        }
        const graphMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/graph$/);
        if (graphMatch && method === "GET") {
          const graph = relationGraph(decodeURIComponent(graphMatch[1]!));
          await route.fulfill(
            graph.nodes.length
              ? { json: graph }
              : { status: 404, json: { error: "not found" } },
          );
          return;
        }
        const messageMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/messages$/);
        if (messageMatch && method === "POST") {
          chat.appendMessage(decodeURIComponent(messageMatch[1]!), String(body.text ?? ""));
          await route.fulfill({ json: { ok: true } });
          return;
        }
        const flowMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/flow$/);
        if (flowMatch) {
          const flow = chat.flow(decodeURIComponent(flowMatch[1]!));
          await route.fulfill(flow ? { json: flow } : { status: 404, json: {} });
          return;
        }
        if (pathname === "/api/schedules/preview" && method === "POST") {
          await route.fulfill({ json: { times: schedules.preview(body.rule) } });
          return;
        }
        if (pathname === "/api/schedules") {
          if (method === "POST") {
            await route.fulfill({ json: { schedule: schedules.create(body) } });
          } else {
            await route.fulfill({ json: { schedules: schedules.list() } });
          }
          return;
        }
        const enableMatch = pathname.match(/^\/api\/schedules\/([^/]+)\/enable$/);
        if (enableMatch && method === "POST") {
          await route.fulfill({
            json: {
              schedule: schedules.setEnabled(
                decodeURIComponent(enableMatch[1]!),
                Boolean(body.enabled),
              ),
            },
          });
          return;
        }
        const runMatch = pathname.match(/^\/api\/schedules\/([^/]+)\/run$/);
        if (runMatch && method === "POST") {
          await route.fulfill({
            json: schedules.runNow(decodeURIComponent(runMatch[1]!)),
          });
          return;
        }
        const scheduleMatch = pathname.match(/^\/api\/schedules\/([^/]+)$/);
        if (scheduleMatch) {
          const id = decodeURIComponent(scheduleMatch[1]!);
          if (method === "PUT") {
            await route.fulfill({ json: { schedule: schedules.update(id, body) } });
          } else if (method === "DELETE") {
            schedules.remove(id);
            await route.fulfill({ json: { ok: true } });
          }
          return;
        }
        if (pathname === "/api/memories") {
          const workspaceKey = url.searchParams.get("workspaceKey");
          if (method === "POST") {
            const memory = memories.create(body as MemoryInput);
            await route.fulfill({ status: 201, json: { memory } });
          } else {
            await route.fulfill({
              json: {
                workspaces: memories.workspaces(),
                workspaceKey,
                memories: memories.list(workspaceKey),
              },
            });
          }
          return;
        }
        const memoryMatch = pathname.match(/^\/api\/memories\/([^/]+)$/);
        if (memoryMatch) {
          const id = decodeURIComponent(memoryMatch[1]!);
          const workspaceKey = url.searchParams.get("workspaceKey");
          if (method === "PUT") {
            await route.fulfill({
              json: { memory: memories.update(id, body as MemoryInput, workspaceKey) },
            });
          } else if (method === "DELETE") {
            memories.remove(id, workspaceKey);
            await route.fulfill({ json: { ok: true } });
          }
          return;
        }
        if (pathname === "/api/calendar") {
          const date = url.searchParams.get("date") ?? localToday();
          const result =
            url.searchParams.get("view") === "week"
              ? schedules.calendarWeek(date)
              : schedules.calendarDay(date);
          await route.fulfill({ json: result });
          return;
        }
        await route.fulfill({ json: {} });
      });

      await use({ chat, schedules, memories });
    },
    { auto: true },
  ],
});

export { expect };
