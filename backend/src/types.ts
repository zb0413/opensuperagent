/** Shared domain types. All of these are persisted in state.sqlite. */

import type { McpServerConfig, McpTransportConfig } from "./mcp/schema.js";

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

export type SourceKind =
  | "console"
  | "feishu"
  | "github"
  | "webhook"
  | "system"
  | "handoff";
export type AgentType = "pizza" | "pi";

/** A locally spawned (stdio) or remote (HTTP/SSE) MCP server. */
export type McpTransport = McpTransportConfig;
export type McpServerSpec = McpServerConfig;

/** A remote skill source declared by a team pack's config.yml. */
export interface RemoteSkillSpec {
  /** CLI-native source: owner/repo, owner/repo@ref, Git URL, local path, etc. */
  source: string;
  /** Skill names or glob patterns passed to `skills add --skill`. */
  skills: string[];
  /** Target agent directory used by the skills CLI; defaults to `codex`. */
  agent?: string;
}

/** A team pack loaded from <teams_dir>/<id>/team.yml or config.yml. */
export interface TeamSpec {
  id: string;
  /** Human-facing team summary, kept for display. */
  description: string;
  /** Routing criteria shown to the Router LLM; falls back to description when absent. */
  routingPrompt?: string;
  triage: string;
  workers: string[];
  /** Whether the pack is enabled; the loader only keeps `active: true`. */
  active?: boolean;
  /** Remote skills installed into this pack's local skills/ directory on startup. */
  remoteSkills?: RemoteSkillSpec[];
  /** Absolute path of the team pack; filled by the loader, not by team.yml. */
  root?: string;
}

export interface WorkerDefinitionSpec {
  id: string;
  description: string;
  systemPrompt: string;
  /** Concrete model id, expanded from environment variables at import time. */
  model: string;
  /** Provider name (or derived id) that serves `model`. */
  provider?: string;
  /** Optional overrides applied to this worker's model route. */
  maxTokens?: number;
  contextWindow?: number;
  temperature?: number;
  topP?: number;
  samplingParams?: Record<string, string | number | boolean>;
  /** Execution backend; falls back to supervisor.agent_type, then "pizza". */
  agent_type?: AgentType;
  /** Per-Run model-call budget; overrides config.worker.max_calls when set. */
  max_calls?: number;
  /** Allowed native CLI commands; cli and task commands are always registered. */
  tools: string[];
  /** Policy for Pizza's native CLI; underscore commands share one tool. */
  cli?: { allowShell: boolean };
  skills: string[];
  /** Names of globally registered MCP servers this Worker may use. */
  mcpServers?: string[];
  /** Per-server tool allowlist; a missing server key means all discovered tools. */
  mcpTools?: Record<string, string[]>;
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

/** Lineage fields shared by tasks in one handoff chain. */
export interface TaskLineageFields {
  /** Original task at the root of the trace chain; null for root tasks. */
  sourceTaskId: string | null;
  /** Direct upstream task that handed off to this task; null for root tasks. */
  parentTaskId: string | null;
  /** Unique id of the whole chain; defaults to the root task id. */
  traceId: string;
  /** Trigger that carried the handoff request into the router; null for root tasks. */
  handoffTriggerId: string | null;
}

export interface Task extends TaskLineageFields {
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

export type HandoffRelationKind =
  | "handoff"
  | "reassign"
  | "continue"
  | "worker_completion";

/**
 * Deterministic snapshot attached to a worker-completion notification so the
 * team triage can judge whether the whole trace is finished.
 */
export interface TriageCompletionNotice {
  traceId: string;
  workerTaskId: string;
  workerId: string;
  outcome: "completed" | "failed";
  summary: string;
  allWorkersDone: boolean;
  failedTaskIds: string[];
  remainingTaskIds: string[];
  /** Workers still active/waiting at snapshot time; empty when allWorkersDone. */
  openTaskIds: string[];
  /** Development checklist item count found in this trace (0 = no checklist). */
  checklistTotal: number;
  /** Checklist items that still need a worker dispatch and a terminal result. */
  checklistPendingIds: string[];
  /** Checklist item ids this worker was dispatched for (structured handoff metadata). */
  workerTaskItemIds: string[];
  /** Files changed by this worker (structured handoff metadata). */
  changedFiles: string[];
  /** True when the worker failed after hitting the response length limit. */
  responseLengthTruncated?: boolean;
  /** True when the failure was classified as a transient transport error. */
  retryableFailure?: boolean;
  /** Auto re-dispatch attempts already used for this failure before escalation. */
  autoRetryAttempt?: number;
}

/** Optional handoff directive carried by a worker's _submit_result result. */
export interface HandoffDirective {
  targetDefinition?: string;
  objective?: string;
  artifactTypes?: string[];
  artifactIndex?: number;
  /**
   * Workspace-relative document attached to the handoff (materialized as
   * docs/handoff-requirements.md) so the objective can stay a short reference
   * instead of inlining the full text.
   */
  artifactPath?: string;
  /** Task whose workspace artifacts are copied into the downstream Task. */
  copyArtifactsFrom?: string;
  /** Checklist item ids covered by this dispatch, e.g. ["T-01"]. */
  taskItemIds?: string[];
  /** Files changed while completing this dispatch, used as completion metadata. */
  changedFiles?: string[];
  /** Router creates the downstream Task immediately, without an LLM routing turn. */
  autoDispatch?: boolean;
  /** Association recorded in the trace journal for the new Task. */
  relationKind?: HandoffRelationKind;
  /** Original Task whose artifacts and worker must be carried into the new Task. */
  continueFromTaskId?: string;
  /** Completion snapshot for relationKind="worker_completion". */
  completionNotice?: TriageCompletionNotice;
  reason?: string;
}

export type TaskQuestionType = "single" | "multi" | "text";

/** A structured question a worker asks the user via `needs_input`. */
export interface TaskQuestion {
  id: string;
  type: TaskQuestionType;
  prompt: string;
  options?: string[];
  required?: boolean;
  placeholder?: string;
}

export interface TaskAnswer {
  id: string;
  value: string | string[];
}

export interface TaskResult {
  outcome: SubmitOutcome;
  notice: string;
  summary: string;
  artifacts?: string[];
  artifactTypes?: string[];
  handoff?: HandoffDirective;
  questions?: TaskQuestion[];
  answers?: TaskAnswer[];
  /** Set by the code gate when a triage conclusion is held for human confirmation. */
  awaitingConfirmation?: boolean;
}

export interface HandoffRequest {
  sourceTaskId: string;
  targetDefinition?: string;
  objective?: string;
  artifactIndex?: number;
  artifactTypes?: string[];
  /** Directive-supplied workspace-relative document to attach. */
  artifactPath?: string;
  /** Directive-supplied source task whose artifacts are copied forward. */
  copyArtifactsFrom?: string;
  /** Checklist item ids covered by this dispatch, recorded in trigger payload. */
  taskItemIds?: string[];
  /** Files changed while completing this dispatch, recorded in trigger payload. */
  changedFiles?: string[];
  initiatedBy: "api" | "worker";
  traceId?: string;
  parentTaskId?: string;
  autoDispatch?: boolean;
  relationKind?: HandoffRelationKind;
  /** Original Task for a `continue` relation; overrides directive-supplied routing. */
  continueFromTaskId?: string;
  /** Completion snapshot for `worker_completion` notifications. */
  completionNotice?: TriageCompletionNotice;
  reason?: string;
  sourceOutcome?: SubmitOutcome;
}

export interface HandoffResult {
  triggerId: string;
  traceId: string;
  status: "routed";
  sourceTaskId: string;
  targetDefinition: string;
  relationKind?: HandoffRelationKind;
  created: boolean;
  /** Placeholder Task reserved synchronously for the downstream work. */
  taskId?: string;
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
  /** Internal handoffs must reach the router even when the thread has open tasks. */
  forceRouter?: boolean;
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
