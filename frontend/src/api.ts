import { t as tr } from "./i18n";
export type TaskStatus =
  | "pending"
  | "active"
  | "waiting"
  | "completed"
  | "failed"
  | "cancelled";
export interface WorkerDefinition {
  id: string;
  description: string;
  systemPrompt: string;
  model: string;
  provider?: string;
  resolvedModel?: string;
  resolvedProvider?: string;
  agent_type?: "pizza" | "pi";
  tools: string[];
  cli?: { allowShell: boolean };
  skills: string[];
  mcpServers?: string[];
  mcpTools?: Record<string, string[]>;
}
export interface TeamView {
  id: string;
  description: string;
  routingPrompt?: string;
  triage: string;
  workers: string[];
}
export interface McpToolView {
  server: string;
  name: string;
  exposedName: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}
export type McpTransportView =
  | {
      type: "stdio";
      command: string;
      args?: string[];
      cwd?: string;
      hasEnv: boolean;
    }
  | {
      type: "http" | "sse";
      url: string;
      hasHeaders: boolean;
    };
export interface McpServerView {
  name: string;
  description?: string;
  enabled: boolean;
  status: "pending" | "connected" | "failed" | "disabled";
  transport: McpTransportView;
  tools: McpToolView[];
  error?: string;
}
export interface TaskQuestion {
  id: string;
  type: "single" | "multi" | "text";
  prompt: string;
  options?: string[];
  required?: boolean;
  placeholder?: string;
}

export interface TaskAnswer {
  id: string;
  value: string | string[];
}

export interface Task {
  id: string;
  objective: string;
  definition: WorkerDefinition;
  originTriggerId: string;
  sourceTaskId: string | null;
  parentTaskId: string | null;
  traceId: string;
  handoffTriggerId: string | null;
  workspacePath: string;
  branch: string | null;
  status: TaskStatus;
  result: {
    outcome: string;
    notice: string;
    summary: string;
    artifacts?: string[];
    artifactTypes?: string[];
    handoff?: {
      targetDefinition?: string;
      objective?: string;
      artifactTypes?: string[];
      artifactIndex?: number;
    };
    questions?: TaskQuestion[];
    answers?: TaskAnswer[];
    awaitingConfirmation?: boolean;
  } | null;
  createdAt: string;
  updatedAt: string;
  source: string;
  runCount: number;
}
export interface TaskPageParams {
  q?: string;
  status?: string;
  source?: string;
  worker?: string;
  offset?: number;
  limit?: number;
  traceId?: string;
}
export interface TaskPage {
  tasks: Task[];
  total: number;
  offset: number;
  limit: number;
  counts: Record<string, number>;
}
export interface TaskGraphNode {
  id: string;
  task: Task;
  depth: number;
}
export interface TaskGraphEdge {
  id: string;
  source: string;
  target: string;
  kind: "parent" | "source";
}
export interface TaskGraphData {
  nodes: TaskGraphNode[];
  edges: TaskGraphEdge[];
  focusId: string | null;
}
export interface JournalEvent {
  id: string;
  scope: string;
  kind: string;
  summary: string;
  payload: unknown;
  createdAt: string;
}
export interface Skill {
  name: string;
  description: string;
  updatedAt: string;
}
export interface SkillDetail extends Skill {
  files: {
    path: string;
    content: string;
    truncated: boolean;
  }[];
}
export interface Source {
  id: string;
  configured: boolean;
  transport: string;
  receiveMode?: "websocket" | "webhook";
  connectionState?: string;
  implemented?: boolean;
  count: number;
  lastAt: string | null;
}
export interface Run {
  id: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  inputs: {
    id: string;
    source: string;
    preview: string;
    steer: number;
    threadId?: string | null;
    createdAt?: string;
  }[];
  actions: {
    tool: string;
    toolCallId: string;
    result: unknown;
    createdAt: string;
  }[];
}
export interface RouterTrace extends Omit<Run, "actions"> {
  model?: { provider: string; model: string } | null;
  actions: (Run["actions"][number] & { args: Record<string, unknown> | null; replyText: string | null })[];
  journal: JournalEvent[];
}
export type RuntimeComponentKind = "watchdog" | "router" | "handoff" | "delivery";

export interface RuntimeComponentStats {
  active: boolean;
  pending: number;
  processed: number;
  messageCount: number;
  lastMessageAt: string | null;
}

export interface MessageRouteView {
  target: string;
  status: string;
  runId: string | null;
  kind?: "router" | "task" | "worker" | "status";
  label?: string;
  workerId?: string;
}

export interface InboxOverviewItem {
  id: string;
  target: string;
  triggerId: string;
  source: string;
  preview: string;
  actorId: string | null;
  threadId: string | null;
  externalId: string;
  status: "pending" | "accepted" | "done" | "cancelled" | "observed";
  mode: "execute" | "observe";
  steer: boolean;
  runId: string | null;
  createdAt: string;
}

export interface InboxOverview {
  total: number;
  pending: number;
  accepted: number;
  done: number;
  cancelled: number;
  observed: number;
  items: InboxOverviewItem[];
}

export interface Overview {
  tasks: Task[];
  definitions: WorkerDefinition[];
  teams: TeamView[];
  mcpServers?: McpServerView[];
  skills: Skill[];
  sources: Source[];
  runtimeComponents: Record<RuntimeComponentKind, RuntimeComponentStats>;
  inbox?: InboxOverview;
  router: {
    model: string;
    instructions: string;
    runs: Run[];
    queued: number;
    active: boolean;
    journal: JournalEvent[];
  };
  watchdog: {
    active: boolean;
    pending: number;
    lastRunAt: string | null;
    messageCount: number;
    lastMessageAt: string | null;
    agentType: string;
    stallAfterSec: number;
  };
  sandbox: {
    active: boolean;
    provider: string;
    activeVms: number;
    failClosed: boolean;
    vmRoot: string;
  };
  scheduler: {
    active: boolean;
    enabled: number;
    total: number;
    running: number;
    nextRunAt: string | null;
  };
  events: JournalEvent[];
  agent: string;
  generatedAt: string;
  stats: {
    total: number;
    active: number;
    open: number;
    completed: number;
    capacity: number;
    runs: number;
    messages: number;
  };
}
export interface InboundMessage {
  id: string;
  source: string;
  preview: string;
  status: string;
  threadId: string | null;
  actorId: string | null;
  externalId: string;
  createdAt: string;
  routes: MessageRouteView[];
}
export interface TaskFlow {
  task: Task;
  lineage: Task[];
  origin: InboundMessage | null;
  runs: Run[];
  routerRuns: Run[];
  journal: JournalEvent[];
  subscriptions: {
    threadId: string;
  }[];
  operations: {
    id: string;
    cmd: string;
    status: string;
    exitCode: number | null;
  }[];
  deliveries: {
    id: string;
    channel: string;
    target: string;
    content: string;
    status: string;
    createdAt: string;
  }[];
}
export interface IngressResult {
  trigger: { id: string };
  duplicate?: boolean;
  taskId?: string;
}

export interface TimingAnalysisRecord {
  id: string;
  taskId: string;
  traceId: string;
  scope: "task" | "trace";
  model: string;
  /** JSON-encoded TimingChainStats from the backend. */
  stats: string;
  analysis: string;
  createdAt: string;
}

export interface CostAnalysisRecord {
  id: string;
  taskId: string;
  traceId: string;
  scope: "task" | "trace";
  model: string;
  /** JSON-encoded CostChainStats from the backend. */
  stats: string;
  analysis: string;
  createdAt: string;
}

export interface WorkspaceChangeView {
  path: string;
  status: string;
  isUntracked: boolean;
}

export interface WorkspaceArtifactView {
  path: string;
  displayPath: string;
  exists: boolean;
  size: number | null;
}

export interface WorkspaceSnapshot {
  taskId: string;
  mode: "git" | "plain" | "unavailable";
  changes: WorkspaceChangeView[];
  artifacts: WorkspaceArtifactView[];
  message: string | null;
}

export interface WorkspaceTreeNode {
  path: string;
  name: string;
  type: "dir" | "file";
  children: WorkspaceTreeNode[];
}

export interface WorkspaceTreeView {
  taskId: string;
  roots: WorkspaceTreeNode[];
  truncated: boolean;
  message: string | null;
}

export interface WorkspaceFileView {
  taskId: string;
  path: string;
  kind: "change" | "artifact";
  status: string | null;
  content: string;
  truncated: boolean;
  message: string | null;
}

export interface SystemInfo {
  dataRoot: string;
  listen: string;
  maxActiveTasks: number;
  activeTasks: number;
  openTasks: number;
  unknownOps: number;
  pendingDeliveries: number;
  definitions: number;
  skills: number;
  agent: string;
}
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
export interface ScheduleRuleInput {
  mode: "form" | "cron";
  timeZone: string;
  cron?: string;
  form?: {
    kind: "daily" | "weekly" | "interval";
    atTime?: string;
    weekdays?: number[];
    everyMinutes?: number;
  };
}

export interface ScheduleView {
  id: string;
  name: string;
  prompt: string;
  enabled: boolean;
  rule: ScheduleRuleInput;
  nextRunAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type MemoryKind = "fact" | "decision" | "pitfall";

export interface MemoryView {
  id: string;
  kind?: MemoryKind;
  workspaceKey: string;
  key: string;
  title: string;
  content: string;
  source: string;
  sessionId: string | null;
  runId: string | null;
  importance: number;
  useCount: number;
  lastUsedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MemoryWorkspaceView {
  workspaceKey: string;
  count: number;
}

export interface MemoriesResponse {
  workspaces: MemoryWorkspaceView[];
  workspaceKey: string | null;
  memories: MemoryView[];
}

export interface MemoryInput {
  key: string;
  title: string;
  content: string;
  importance: number;
  kind?: MemoryKind;
  workspaceKey?: string;
}

export type ScheduleOccurrenceStatus =
  | "pending"
  | "running"
  | "success"
  | "failed"
  | "skipped";

export interface CalendarDayOccurrence {
  scheduleId: string;
  scheduleName: string;
  scheduledAt: string;
  status: ScheduleOccurrenceStatus;
  taskId: string | null;
  error: string | null;
}

export interface CalendarDayResponse {
  view: "day";
  date: string;
  timeZone: string;
  occurrences: CalendarDayOccurrence[];
}

export interface CalendarWeekResponse {
  view: "week";
  startDate: string;
  timeZone: string;
  days: { date: string; success: number; failed: number; planned: number }[];
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
export function getToken() {
  return sessionStorage.getItem("osa-token") ?? "";
}
export function setToken(token: string) {
  if (token) sessionStorage.setItem("osa-token", token);
  else sessionStorage.removeItem("osa-token");
}
async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const token = getToken();
  const res = await fetch(path, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...init?.headers,
    },
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as {
      error?: string;
    };
    throw new ApiError(
      res.status,
      res.status === 401
        ? tr("api.tokenRequired")
        : body.error || tr("api.requestFailed", { v0: res.status }),
    );
  }
  return res.json() as Promise<T>;
}
export interface ProviderConfig {
  id: string;
  name: string;
  protocol: "openai-compatible" | "anthropic";
  baseUrl: string;
  models: string[];
  maxTokens: number;
  contextWindow?: number;
  temperature?: number;
  topP?: number;
  samplingParams?: Record<string, string | number | boolean>;
  apiKeyConfigured: boolean;
}
export interface ModelSelection {
  providerId: string;
  model: string;
}
export interface ModelRouting {
  router: ModelSelection | null;
  worker: ModelSelection | null;
  // Optional; falls back to the Router route when unset.
  watchdog?: ModelSelection | null;
  analysis?: ModelSelection | null;
  profiles: Record<string, ModelSelection>;
}
export interface RuntimeSettings {
  revision: number;
  providers: ProviderConfig[];
  routing: ModelRouting;
  adapters: Record<
    "github" | "feishu" | "webhook",
    Record<string, string | boolean | string[]>
  >;
}
export type FeishuSetupStatus =
  | "waiting_scan"
  | "configuring"
  | "ready"
  | "completed"
  | "failed"
  | "expired"
  | "cancelled";
export interface FeishuSetupChat {
  id: string;
  name: string;
}
export interface FeishuSetupSession {
  sessionId: string;
  status: FeishuSetupStatus;
  url?: string;
  expireIn?: number;
  chats?: FeishuSetupChat[];
  error?: string;
  warning?: "event_subscription" | "chat_listing";
  warningMessage?: string;
}
export interface FeishuSetupCompleteInput {
  sessionId: string;
  chats: string[];
  actors?: string[];
  botOpenId?: string;
  allowP2P?: boolean;
}
export interface FeishuConnectionStatus {
  mode: "websocket" | "webhook";
  enabled: boolean;
  state:
    | "disabled"
    | "webhook"
    | "idle"
    | "connecting"
    | "connected"
    | "reconnecting"
    | "failed";
  reconnectAttempts: number;
  lastConnectAt: string | null;
  lastError: string | null;
  lastEventAt: string | null;
  lastIgnoredReason: string | null;
  receivedEvents: number;
  ignoredEvents: number;
}
export interface FeishuAppInfo {
  appName: string | null;
  botName: string | null;
  botOpenId: string | null;
  issue?: string;
}
export interface FeishuEventSubscriptionStatus {
  state: "ok" | "warning" | "skipped";
  message?: string;
  checkedAt?: string;
}
export interface FeishuConfigDetails {
  config: {
    enabled: boolean;
    receiveMode: string;
    apiBaseUrl: string;
    appId: string;
    appSecretConfigured: boolean;
    verificationTokenConfigured: boolean;
    encryptKeyConfigured: boolean;
    chats: string[];
    actors: string[];
    botOpenId: string;
    allowP2P: boolean;
  };
  connection: FeishuConnectionStatus;
  appInfo: FeishuAppInfo;
  chats: { id: string; name: string }[];
  chatWarning?: string;
  eventSubscription?: FeishuEventSubscriptionStatus;
}
export interface FeishuConfigUpdateInput {
  chats: string[];
  actors: string[];
  botOpenId: string;
  allowP2P: boolean;
}
export const api = {
  resolveDelivery: (id: string, status: "sent" | "failed") =>
    req(`/api/deliveries/${id}/resolve`, {
      method: "POST",
      body: JSON.stringify({ status }),
    }),
  settings: () => req<RuntimeSettings>("/api/settings"),
  mcpServers: () => req<{ servers: McpServerView[] }>("/api/mcp/servers"),
  providerModels: (id: string) =>
    req<{
      models: string[];
    }>(`/api/settings/providers/${encodeURIComponent(id)}/models`, {
      method: "POST",
      body: "{}",
    }),
  testProvider: (id: string, model: string) =>
    req<{
      ok: boolean;
      latencyMs: number;
      model: string;
    }>(`/api/settings/providers/${encodeURIComponent(id)}/test`, {
      method: "POST",
      body: JSON.stringify({ model }),
    }),
  testAdapter: (id: string) =>
    req<{
      ok: boolean;
      latencyMs: number;
      chats?: {
        id: string;
        name: string;
      }[];
      hasMore?: boolean;
      warning?: string;
    }>(`/api/settings/adapters/${id}/test`, { method: "POST", body: "{}" }),
  overview: () => req<Overview>("/api/overview"),
  tasks: (traceId?: string) =>
    req<{ tasks: Task[] }>(
      `/api/tasks${traceId ? `?traceId=${encodeURIComponent(traceId)}` : ""}`,
    ),
  taskList: (params: TaskPageParams = {}) => {
    const query = new URLSearchParams();
    for (const key of ["q", "status", "source", "worker", "traceId"] as const)
      if (params[key]) query.set(key, params[key]!);
    if (params.offset !== undefined) query.set("offset", String(params.offset));
    if (params.limit !== undefined) query.set("limit", String(params.limit));
    const suffix = query.toString();
    return req<TaskPage>(`/api/tasks${suffix ? `?${suffix}` : ""}`);
  },
  taskGraph: () => req<TaskGraphData>("/api/tasks/graph"),
  taskGraphFor: (id: string) =>
    req<TaskGraphData>(`/api/tasks/${encodeURIComponent(id)}/graph`),
  workspaceSnapshot: (id: string) =>
    req<WorkspaceSnapshot>(`/api/tasks/${encodeURIComponent(id)}/workspace`),
  workspaceTree: (id: string) =>
    req<WorkspaceTreeView>(`/api/tasks/${encodeURIComponent(id)}/workspace/tree`),
  workspaceFile: (
    id: string,
    path: string,
    kind: "change" | "artifact",
    status: string | null = null,
  ) =>
    req<WorkspaceFileView>(
      `/api/tasks/${encodeURIComponent(id)}/workspace/file?path=${encodeURIComponent(path)}&kind=${kind}${status ? `&status=${encodeURIComponent(status)}` : ""}`,
    ),
  routerTrace: (id: string, signal?: AbortSignal) => req<RouterTrace>(`/api/router/runs/${encodeURIComponent(id)}`, { signal }),
  flow: (id: string) =>
    req<TaskFlow>(`/api/tasks/${encodeURIComponent(id)}/flow`),
  timingAnalysis: (id: string, includeTrace = false) =>
    req<{ analysis: TimingAnalysisRecord }>(
      `/api/tasks/${encodeURIComponent(id)}/timing-analysis`,
      { method: "POST", body: JSON.stringify({ includeTrace }) },
    ),
  timingAnalyses: (id: string) =>
    req<{ analyses: TimingAnalysisRecord[] }>(
      `/api/tasks/${encodeURIComponent(id)}/timing-analyses`,
    ),
  costAnalysis: (id: string, includeTrace = false) =>
    req<{ analysis: CostAnalysisRecord }>(
      `/api/tasks/${encodeURIComponent(id)}/cost-analysis`,
      { method: "POST", body: JSON.stringify({ includeTrace }) },
    ),
  costAnalyses: (id: string) =>
    req<{ analyses: CostAnalysisRecord[] }>(
      `/api/tasks/${encodeURIComponent(id)}/cost-analyses`,
    ),
  skill: (name: string) =>
    req<SkillDetail>(`/api/skills/${encodeURIComponent(name)}`),
  messages: (source = "", offset = 0, query = "") =>
    req<{
      total: number;
      messages: InboundMessage[];
    }>(
      `/api/messages?source=${encodeURIComponent(source)}&offset=${offset}&query=${encodeURIComponent(query)}`,
    ),
  feishuStatus: () =>
    req<FeishuConnectionStatus>("/api/settings/adapters/feishu/status"),
  feishuDetails: () =>
    req<FeishuConfigDetails>("/api/settings/adapters/feishu/details"),
  feishuEnsureEvents: () =>
    req<FeishuEventSubscriptionStatus>(
      "/api/settings/adapters/feishu/ensure-events",
      { method: "POST", body: "{}" },
    ),
  feishuUpdate: (input: FeishuConfigUpdateInput) =>
    req<FeishuConfigDetails>("/api/settings/adapters/feishu/update", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  feishuSetupStart: () =>
    req<FeishuSetupSession>("/api/settings/adapters/feishu/setup", {
      method: "POST",
      body: "{}",
    }),
  feishuSetupStatus: (sessionId: string) =>
    req<FeishuSetupSession>(
      `/api/settings/adapters/feishu/setup/status?sessionId=${encodeURIComponent(sessionId)}`,
    ),
  feishuSetupComplete: (input: FeishuSetupCompleteInput) =>
    req<FeishuSetupSession>("/api/settings/adapters/feishu/setup/complete", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  feishuSetupCancel: (sessionId: string) =>
    req<{ ok: boolean }>("/api/settings/adapters/feishu/setup/cancel", {
      method: "POST",
      body: JSON.stringify({ sessionId }),
    }),
  reconnectFeishu: () =>
    req<FeishuConnectionStatus>("/api/settings/adapters/feishu/reconnect", {
      method: "POST",
      body: "{}",
    }),
  createTask: (text: string, workingDir?: string) =>
    req<IngressResult>("/api/tasks", {
      method: "POST",
      body: JSON.stringify(
        workingDir?.trim()
          ? { text, workingDir: workingDir.trim() }
          : { text },
      ),
    }),
  continueTask: (taskId: string, objective?: string) =>
    req<IngressResult>(`/api/tasks/${encodeURIComponent(taskId)}/continue`, {
      method: "POST",
      body: JSON.stringify(objective ? { objective } : {}),
    }),
  confirmTask: (taskId: string) =>
    req<Task>(`/api/tasks/${encodeURIComponent(taskId)}/confirm`, {
      method: "POST",
      body: "{}",
    }),
  handoff: (
    taskId: string,
    body?: {
      targetDefinition?: string;
      artifactIndex?: number;
      objective?: string;
    },
  ) =>
    req<{
      triggerId: string;
      traceId: string;
      status: "routed";
      sourceTaskId: string;
      targetDefinition: string;
      created: boolean;
      taskId?: string;
    }>(
      `/api/tasks/${encodeURIComponent(taskId)}/handoff`,
      {
        method: "POST",
        body: JSON.stringify(body ?? {}),
      },
    ),
  routerMessage: (text: string) =>
    req("/api/router/messages", {
      method: "POST",
      body: JSON.stringify({ text }),
    }),
  answer: (id: string, answers: TaskAnswer[]) =>
    req<{ task: Task; updated: boolean; resumed?: boolean }>(
      `/api/tasks/${encodeURIComponent(id)}/answers`,
      {
        method: "POST",
        body: JSON.stringify({ answers }),
      },
    ),
  message: (id: string, text: string, steer = false) =>
    req(`/api/tasks/${id}/messages`, {
      method: "POST",
      body: JSON.stringify({ text, steer }),
    }),
  stop: (id: string) =>
    req(`/api/tasks/${id}/stop`, { method: "POST", body: "{}" }),
  schedules: () => req<{ schedules: ScheduleView[] }>("/api/schedules"),
  createSchedule: (input: {
    name: string;
    prompt: string;
    rule: ScheduleRuleInput;
    enabled?: boolean;
  }) =>
    req<{ schedule: ScheduleView }>("/api/schedules", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  previewScheduleRule: (rule: ScheduleRuleInput) =>
    req<{ times: string[] }>("/api/schedules/preview", {
      method: "POST",
      body: JSON.stringify({ rule }),
    }),
  updateSchedule: (
    id: string,
    patch: Partial<{
      name: string;
      prompt: string;
      rule: ScheduleRuleInput;
      enabled: boolean;
    }>,
  ) =>
    req<{ schedule: ScheduleView }>(`/api/schedules/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(patch),
    }),
  setScheduleEnabled: (id: string, enabled: boolean) =>
    req<{ schedule: ScheduleView }>(
      `/api/schedules/${encodeURIComponent(id)}/enable`,
      { method: "POST", body: JSON.stringify({ enabled }) },
    ),
  runSchedule: (id: string) =>
    req<{ occurrenceId: string; scheduledAt: string; triggerId: string }>(
      `/api/schedules/${encodeURIComponent(id)}/run`,
      { method: "POST", body: "{}" },
    ),
  deleteSchedule: (id: string) =>
    req<{ ok: boolean }>(`/api/schedules/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  memories: (workspaceKey?: string) =>
    req<MemoriesResponse>(
      workspaceKey
        ? `/api/memories?workspaceKey=${encodeURIComponent(workspaceKey)}`
        : "/api/memories",
    ),
  createMemory: (input: MemoryInput) =>
    req<{ memory: MemoryView }>("/api/memories", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  updateMemory: (id: string, input: MemoryInput) =>
    req<{ memory: MemoryView }>(`/api/memories/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(input),
    }),
  deleteMemory: (id: string, workspaceKey?: string) =>
    req<{ ok: boolean }>(
      `/api/memories/${encodeURIComponent(id)}${
        workspaceKey
          ? `?workspaceKey=${encodeURIComponent(workspaceKey)}`
          : ""
      }`,
      { method: "DELETE" },
    ),
  calendarDay: (date: string, timeZone: string) =>
    req<CalendarDayResponse>(
      `/api/calendar?view=day&date=${encodeURIComponent(date)}&timeZone=${encodeURIComponent(timeZone)}`,
    ),
  calendarWeek: (date: string, timeZone: string) =>
    req<CalendarWeekResponse>(
      `/api/calendar?view=week&date=${encodeURIComponent(date)}&timeZone=${encodeURIComponent(timeZone)}`,
    ),
  system: () => req<SystemInfo>("/api/system"),
  selfCheck: (signal?: AbortSignal) =>
    req<SelfCheckReport>("/api/system/self-check", {
      method: "POST",
      body: "{}",
      signal,
    }),
};
// Polling also covers state changes without journal events and authenticated deployments.
export function subscribeEvents(
  onEvent: () => void,
  onState: (connected: boolean) => void,
): () => void {
  const token = getToken();
  if (!token) {
    const es = new EventSource("/api/events");
    es.addEventListener("ready", () => {
      onState(true);
      onEvent();
    });
    es.addEventListener("journal", onEvent);
    es.addEventListener("tasks", onEvent);
    es.onerror = () => onState(false);
    return () => es.close();
  }

  let stopped = false;
  let controller: AbortController | null = null;
  let reconnectTimer: number | undefined;

  const handleFrame = (frame: string) => {
    let event = "message";
    for (const line of frame.replace(/\r/g, "").split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
    }
    if (event === "ready") {
      onState(true);
      onEvent();
    } else if (event === "journal" || event === "tasks") onEvent();
  };

  const connect = async () => {
    if (stopped) return;
    controller = new AbortController();
    try {
      const res = await fetch("/api/events", {
        headers: {
          Accept: "text/event-stream",
          Authorization: `Bearer ${token}`,
        },
        signal: controller.signal,
      });
      if (!res.ok || !res.body) throw new Error(`events status ${res.status}`);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      while (!stopped) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let boundary = buffer.indexOf("\n\n");
        while (boundary !== -1) {
          const frame = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          handleFrame(frame);
          boundary = buffer.indexOf("\n\n");
        }
      }
    } catch {
      // The reconnection below also covers abort and transient network failures.
    } finally {
      controller = null;
      if (!stopped) onState(false);
    }
    if (!stopped) reconnectTimer = window.setTimeout(() => void connect(), 2000);
  };

  void connect();
  return () => {
    stopped = true;
    if (reconnectTimer !== undefined) window.clearTimeout(reconnectTimer);
    controller?.abort();
  };
}
