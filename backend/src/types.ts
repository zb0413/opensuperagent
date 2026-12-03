/** Shared domain types. All of these are persisted in state.sqlite. */

export type TriggerStatus = "pending" | "routed" | "ignored";
export type TaskStatus =
  | "pending"
  | "active"
  | "waiting"
  | "completed"
  | "failed"
  | "cancelled";
export type RunStatus =
  | "pending"
  | "submitted"
  | "completed"
  | "aborted"
  | "failed";
export type SubscriptionRole = "executor" | "observer";
export type InboxMode = "execute" | "observe";
export type InboxStatus =
  | "pending"
  | "accepted"
  | "done"
  | "cancelled"
  | "observed";
export type OperationStatus =
  | "pending"
  | "running"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "unknown";
export type DeliveryStatus =
  | "sending"
  | "pending"
  | "sent"
  | "failed"
  | "unknown";
export type SubmitOutcome = "completed" | "failed" | "needs_input";

export type SourceKind = "console" | "feishu" | "github" | "webhook" | "system";
export type AgentType = "pizza" | "pi";

export interface WorkerDefinitionSpec {
  id: string;
  description: string;
  systemPrompt: string;
  /** Model profile name; resolves through routing.profiles when configured. */
  model: string;
  /** Provider name (or derived id) used to initialize this profile's route. */
  provider?: string;
  /** Optional overrides applied when initializing this worker's model. */
  maxTokens?: number;
  contextWindow?: number;
  temperature?: number;
  topP?: number;
  samplingParams?: Record<string, string | number | boolean>;
  /** Execution backend; falls back to supervisor.agent_type, then "pizza". */
  agent_type?: AgentType;
  /** Allowed native CLI commands; cli and task commands are always registered. */
  tools: string[];
  /** Policy for Pizza's native CLI; underscore commands share one tool. */
  cli?: { allowShell: boolean };
  skills: string[];
}

export interface Trigger {
  id: string;
  source: SourceKind | string;
  externalId: string;
  threadId: string | null;
  actorId: string | null;
  payloadRef: string;
  preview: string;
  status: TriggerStatus;
  createdAt: string;
}

export type ThreadStatus = "active" | "archived";

export interface Thread {
  id: string;
  source: string;
  externalKey: string;
  status: ThreadStatus;
  ownerTaskId: string | null;
  lastSeq: number;
  createdAt: string;
  updatedAt: string;
}

export interface ThreadEvent {
  id: string;
  threadId: string;
  seq: number;
  triggerId: string | null;
  kind: string;
  summary: string;
  payloadRef: string | null;
  createdAt: string;
}

export interface Task {
  id: string;
  ownerId: string;
  objective: string;
  definition: WorkerDefinitionSpec;
  originTriggerId: string;
  workspacePath: string;
  branch: string | null;
  status: TaskStatus;
  result: TaskResult | null;
  createdAt: string;
  updatedAt: string;
}

export interface TaskResult {
  outcome: SubmitOutcome;
  notice: string;
  summary: string;
  artifacts?: string[];
  artifactTypes?: string[];
}

export interface SessionRow {
  id: string;
  owner: string; // 'router' | task_id
  eventsPath: string;
  createdAt: string;
}

export interface Run {
  id: string;
  sessionId: string;
  status: RunStatus;
  inputTokens: number | null;
  outputTokens: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface InboxItem {
  id: string;
  target: string; // 'router' | task_id
  triggerId: string;
  steer: boolean;
  mode: InboxMode;
  status: InboxStatus;
  runId: string | null;
  createdAt: string;
}

export interface ToolAction {
  sessionId: string;
  toolCallId: string;
  runId: string;
  tool: string;
  result: unknown;
  createdAt: string;
}

export interface Operation {
  id: string;
  taskId: string;
  cmd: string;
  status: OperationStatus;
  pgid: number | null;
  procStartTime: string | null;
  deadlineAt: string | null;
  logPath: string | null;
  exitCode: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface Delivery {
  id: string;
  idempotencyKey: string;
  channel: string;
  target: string;
  content: string;
  status: DeliveryStatus;
  externalMessageId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SkillMeta {
  name: string;
  description: string;
  updatedAt: string;
}

export interface SkillFile {
  skillName: string;
  path: string;
  content: Buffer;
  mode: number;
}

export interface IngressInput {
  source: SourceKind | string;
  externalId: string;
  threadId?: string | null;
  actorId?: string | null;
  preview: string;
  /** Full payload written under blobs/; stored as payload_ref. */
  payload: unknown;
  /** Console may target a specific task. */
  taskId?: string | null;
  steer?: boolean;
  /** Control command, e.g. stop. */
  control?: { kind: "stop"; taskId: string } | null;
}

export type ScheduleRuleMode = "form" | "cron";
export type ScheduleFormKind = "daily" | "weekly" | "interval";

export interface ScheduleFormRule {
  kind: ScheduleFormKind;
  /** Local wall-clock time (HH:mm) in rule.timeZone. */
  atTime?: string;
  /** 0 = Sunday, 6 = Saturday. */
  weekdays?: number[];
  everyMinutes?: number;
}

export interface ScheduleRuleInput {
  mode: ScheduleRuleMode;
  timeZone: string;
  cron?: string;
  form?: ScheduleFormRule;
}

export type ScheduleOccurrenceStatus =
  | "pending"
  | "running"
  | "success"
  | "failed"
  | "skipped";

export interface ScheduledTask {
  id: string;
  name: string;
  prompt: string;
  enabled: boolean;
  archived: boolean;
  rule: ScheduleRuleInput;
  createdAt: string;
  updatedAt: string;
}

export interface ScheduleOccurrence {
  id: string;
  scheduleId: string;
  scheduledAt: string;
  status: ScheduleOccurrenceStatus;
  taskId: string | null;
  triggerId: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ScheduleOccurrenceView extends ScheduleOccurrence {
  scheduleName: string;
}
