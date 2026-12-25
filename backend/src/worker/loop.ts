import { triggerText } from "../ingress/text.js";
import type { DataPaths } from "../paths.js";
import type { Store } from "../storage/index.js";
import type { SessionManager } from "../session/manager.js";
import type { AgentType, InboxItem, Run, Task, Trigger } from "../types.js";
import { scanWorkspaceArtifacts } from "../tasks/artifacts.js";
import { resolveAgentType } from "../agent-type.js";
import type { WorkerControls } from "./controls.js";
import { QUESTION_HINT } from "./commands.js";
import type { WorkerPredicate } from "./allowlist.js";
import type { EventBus } from "../events/bus.js";
import { emitTaskDiagnosticOnce } from "../events/diagnostics.js";
import { currentClient } from "../storage/client.js";
import type { McpClientManager, McpToolDescriptor } from "../mcp/index.js";
import { classifyTransientFailure } from "../triage/failure-classification.js";

const MAX_RESULT_FOLLOWUPS = 2;

/** Worker turn loop: one session per Task, bounded by max_active_tasks. */
export class WorkerLoop {
  private readonly busy = new Set<string>();

  constructor(
    private readonly store: Store,
    private readonly sessions: SessionManager,
    private readonly controls: WorkerControls,
    private readonly events: EventBus,
    private readonly maxConcurrent = 2,
    private readonly paths?: DataPaths,
    private readonly redact = (message: string) => message,
    private readonly defaultAgentType: AgentType = "pizza",
    private readonly isWorkerEnabled: WorkerPredicate = () => true,
    private readonly mcp?: McpClientManager,
    private readonly vmWorkspacePath = "/workspace",
  ) {}

  async tickAll(): Promise<number> {
    const openTasks = await this.store.tasks.listOpen();
    const candidates = await Promise.all(
      openTasks.map(async (task) => ({
        id: task.id,
        allowed:
          this.isWorkerEnabled(task.definition.id) ||
          (await this.hasAnswerResume(task.id)),
      })),
    );
    const outcomes = await Promise.allSettled(
      candidates.filter((task) => task.allowed).map((task) => this.tick(task.id)),
    );
    const failure = outcomes.find((r) => r.status === "rejected");
    if (failure?.status === "rejected") throw failure.reason;
    return outcomes.filter((r) => r.status === "fulfilled" && r.value).length;
  }

  private async hasAnswerResume(taskId: string): Promise<boolean> {
    const pending = await this.store.inbox.listPending(taskId);
    for (const item of pending) {
      const trigger = await this.store.triggers.get(item.triggerId);
      if (
        trigger?.source === "system" &&
        trigger.externalId.startsWith(`task-answers:${taskId}:`)
      )
        return true;
    }
    return false;
  }

  async tick(taskId: string): Promise<boolean> {
    if (this.busy.has(taskId) || this.busy.size >= this.maxConcurrent)
      return false;
    this.busy.add(taskId);
    try {
      const task = await this.store.tasks.get(taskId);
      if (!task || this.store.tasks.isTerminal(task.status)) return false;
      if (
        !this.isWorkerEnabled(task.definition.id) &&
        !(await this.hasAnswerResume(taskId))
      )
        return false;
      if (
        (await this.store.tasks.hasSubscription(taskId)) &&
        !(await this.store.tasks.isExecutor(taskId))
      )
        return false;
      if (!(await this.sessions.isIdle(taskId))) {
        emitTaskDiagnosticOnce(this.events, {
          key: `worker-run-busy:${taskId}`,
          scope: taskId,
          kind: "continuation",
          summary: "上一轮模型执行仍未结束，Worker 暂未启动新一轮。",
        });
        return false;
      }
      const activeOperation = await this.store.operations.findActiveForTask(taskId);
      if (activeOperation) {
        emitTaskDiagnosticOnce(this.events, {
          key: `worker-operation-wait:${activeOperation.id}`,
          scope: taskId,
          kind: "continuation",
          summary: `任务正在等待后台命令 ${activeOperation.id} 完成，暂不启动新一轮模型执行。`,
          payload: { operationId: activeOperation.id },
        });
        return false;
      }

      const pending = await this.store.inbox.listPending(taskId);
      const session = await this.sessions.ensureSession(taskId);
      if (
        pending.length === 0 &&
        !(await this.store.runs.findActive(session.id))
      ) {
        const latest = await this.store.runs.latest(session.id);
        return latest ? this.settleRun(taskId, latest) : false;
      }

      if (task.status === "pending" || task.status === "waiting") {
        await this.store.tasks.transition(taskId, task.status, "active");
      }

      const agentType = resolveAgentType(task.definition, this.defaultAgentType);
      const handle = await this.sessions.open(taskId, {
        cwd: task.workspacePath,
        systemPrompt: buildWorkerPrompt(
          task.definition.systemPrompt,
          task.definition.skills,
          agentType,
          this.mcp?.toolsFor(task.definition) ?? [],
          task.workspacePath,
          this.vmWorkspacePath,
        ),
        model: task.definition.model,
        definition: task.definition,
        agentType,
      });

      const batch = await this.sessions.beginRun(taskId, async (items) => {
        const db = currentClient();
        const priorInbox = await db.inbox.findMany({
          where: { target: taskId, status: { in: ["done", "observed"] } },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: 30,
        });
        const histories = await Promise.all(
          priorInbox.reverse().map(async (row) => {
            const prior = await this.store.triggers.get(row.triggerId);
            return prior
              ? `- earlier input ${prior.id} (${prior.source}): ${(this.paths ? triggerText(this.paths, prior) : prior.preview).slice(0, 4000)}`
              : "";
          }),
        );
        const history = histories.join("\n").slice(-32000);
        const operation = await this.store.operations.findActiveForTask(taskId);
        const enriched = await Promise.all(
          orderInbox(items).map(async (i) => {
            const t = (await this.store.triggers.get(i.triggerId))!;
            return {
              item: i,
              trigger: this.paths
                ? { ...t, preview: triggerText(this.paths, t) }
                : t,
            };
          }),
        );
        return (
          `## Task objective\n${task.objective}\n\n## Runtime state\nCurrent UTC time: ${new Date().toISOString()}\nWorkspace (host): ${task.workspacePath}\nVM workspace (shell cwd): ${this.vmWorkspacePath}\nShell environment: Linux bash inside the AgentOS VM (not PowerShell). Before any shell command, probe the environment first (for example \`pwd && echo "$SHELL" && uname -s && ls\`) and confirm the working path.\nActive operation: ${operation ? `${operation.id} (${operation.status}), deadline=${operation.deadlineAt}. Do not poll or write while busy; wait for its completion event.` : "none"}\n\n## Earlier processed inputs (context; preserve outstanding requirements, do not repeat completed side effects)\n${history || "(none)"}\n\n## New inputs\n` +
          formatWorkerBatch(enriched)
        );
      });
      if (!batch) return false;

      await this.store.runs.transition(batch.run.id, "pending", "submitted");
      try {
        await handle.prompt(batch.promptText);
      } catch (error) {
        const reason = this.redact(
          error instanceof Error ? error.message : String(error),
        );
        await this.store.runs.transition(batch.run.id, "submitted", "failed");
        const runStatus = (await this.store.runs.get(batch.run.id))?.status;
        const preserved = /Model call budget exceeded/i.test(reason)
          ? await this.preservePartialWork(task, batch.run, reason, "budget")
          : runStatus === "aborted"
            ? await this.preservePartialWork(task, batch.run, reason, "aborted")
            : null;
        if (!preserved) await this.failRun(taskId, batch.run, reason);
        throw error;
      } finally {
        if ((await this.store.runs.get(batch.run.id))?.status === "submitted") {
          await this.store.runs.transition(batch.run.id, "submitted", "completed");
        }
        await this.store.inbox.markDone(batch.items.map((i) => i.id));
      }

      await this.settleRun(taskId, (await this.store.runs.get(batch.run.id))!);
      return true;
    } finally {
      this.busy.delete(taskId);
    }
  }

  private async hasResult(runId: string): Promise<boolean> {
    const actions = await this.store.toolActions.listByRun(runId);
    return actions.some(
      (action) =>
        action.tool === "submit_result" &&
        (action.result as { ok?: boolean } | null)?.ok === true,
    );
  }

  private async diagnoseSettlementBlock(
    taskId: string,
    runId: string,
  ): Promise<boolean> {
    const operation = await this.store.operations.findActiveForTask(taskId);
    const pending = await this.store.inbox.listPending(taskId);
    if (!operation && pending.length === 0) return false;
    const detail = operation
      ? `后台命令 ${operation.id} 仍在运行`
      : `仍有 ${pending.length} 条输入待处理`;
    emitTaskDiagnosticOnce(this.events, {
      key: `worker-settle-blocked:${runId}:${operation?.id ?? "inbox"}`,
      scope: taskId,
      kind: "error",
      summary: this.redact(`任务暂未收尾：${detail}，等待条件满足后继续。`),
      payload: { runId, operationId: operation?.id ?? null, pending: pending.length },
    });
    return true;
  }

  /**
   * A budget guard or an abort is an interruption, not a loss of the work
   * already done. Register the files on disk as artifacts so the Task is
   * terminal but resumable via Continue instead of ending with an empty
   * failure result.
   */
  private async preservePartialWork(
    task: Task,
    run: Run,
    reason: string,
    cause: "budget" | "aborted",
  ): Promise<{ paths: string[] } | null> {
    const scan = scanWorkspaceArtifacts(task.workspacePath);
    const label = cause === "budget" ? "模型调用预算已用尽" : "任务执行被中断";
    const summary = [
      `${label}，本轮已完成的工作已保存在工作区并登记为成果物。${reason}`,
      scan.paths.length ? `成果物：${scan.paths.join(", ")}` : "",
      scan.truncated ? "部分文件因大小或数量限制未登记到成果物清单。" : "",
      "可点击“继续任务”，由新任务从这些成果物接着做。",
    ]
      .filter(Boolean)
      .join("\n");
    const result = await this.controls.submitResult({
      taskId: task.id,
      sessionId: run.sessionId,
      runId: run.id,
      toolCallId: `system:partial-result:${run.id}`,
      outcome: "failed",
      notice: `${label}，已保存 ${scan.paths.length} 项已完成成果；可继续任务接着做。`,
      summary,
      artifacts: scan.paths,
    });
    if (!result.ok) return null;
    this.events.emit({
      scope: task.id,
      kind: "continuation",
      summary: `${label}后已落盘 ${scan.paths.length} 项成果物，任务可续接。`,
      payload: { runId: run.id, cause, artifacts: scan.paths, truncated: scan.truncated },
    });
    return { paths: scan.paths };
  }

  private async failRun(taskId: string, run: Run, reason: string): Promise<boolean> {
    const task = await this.store.tasks.get(taskId);
    if (
      !task ||
      this.store.tasks.isTerminal(task.status) ||
      (await this.hasResult(run.id))
    )
      return false;
    if (await this.diagnoseSettlementBlock(taskId, run.id)) return false;
    const summary = this.redact(reason);
    await this.controls.submitResult({
      taskId,
      sessionId: run.sessionId,
      runId: run.id,
      toolCallId: `system:result-failure:${run.id}`,
      outcome: "failed",
      notice: `任务执行未完成：${summary}`,
      summary,
    });
    const failureKind = classifyTransientFailure(summary);
    this.events.emit({
      scope: taskId,
      kind: "error",
      summary,
      payload: { runId: run.id, ...(failureKind ? { failureKind } : {}) },
    });
    return true;
  }

  private async settleRun(taskId: string, run: Run): Promise<boolean> {
    const task = await this.store.tasks.get(taskId);
    if (
      !task ||
      this.store.tasks.isTerminal(task.status) ||
      (await this.hasResult(run.id))
    )
      return false;
    if (await this.diagnoseSettlementBlock(taskId, run.id)) return false;
    if (run.status === "failed" || run.status === "aborted") {
      const events = await this.events.list(taskId, 20);
      const reason = events.find((event) => event.kind === "error")?.summary;
      const fallback = "本轮执行中断，可在任务中发送新的消息重试。";
      if (run.status === "aborted") {
        const preserved = await this.preservePartialWork(
          task,
          run,
          reason ?? fallback,
          "aborted",
        );
        if (preserved) return true;
      }
      return this.failRun(taskId, run, reason ?? fallback);
    }
    if (run.status !== "completed") return false;

    const inputRows = await currentClient().inbox.findMany({
      where: { runId: run.id },
      include: { trigger: true },
    });
    const priorAttempts = inputRows.map((row) =>
      row.trigger.source === "system"
        ? Number(
            /^worker-result:run_[a-zA-Z0-9]+:(\d+)$/.exec(
              row.trigger.externalId,
            )?.[1] ?? 0,
          )
        : 0,
    );
    const attempt = inputRows.some((row) => row.trigger.source !== "system")
      ? 1
      : Math.max(0, ...priorAttempts) + 1;
    if (attempt > MAX_RESULT_FOLLOWUPS)
      return this.failRun(
        taskId,
        run,
        "模型在两次自动提醒后仍未提交任务结果，已停止执行。可重试或更换模型。",
      );

    const externalId = `worker-result:${run.id}:${attempt}`;
    const agentType = resolveAgentType(task.definition, this.defaultAgentType);
    const truncated = (await this.events.list(taskId, 200)).find((event) => {
      if (event.kind !== "warning") return false;
      const payload = event.payload as {
        runId?: string;
        reason?: string;
        partialOutput?: string;
      } | null;
      return (
        payload?.runId === run.id &&
        payload.reason === "response_length" &&
        typeof payload.partialOutput === "string"
      );
    })?.payload as { partialOutput?: string } | undefined;
    const followupPrompt = buildResultFollowupPrompt(
      agentType,
      attempt,
      MAX_RESULT_FOLLOWUPS,
      truncated?.partialOutput,
    );
    await this.store.transaction(async () => {
      const trigger =
        (await this.store.triggers.findByExternal("system", externalId)) ??
        (await this.store.triggers.insert({
          source: "system",
          externalId,
          threadId: null,
          actorId: "system",
          payloadRef: `run:${run.id}`,
          preview: followupPrompt,
          status: "routed",
        }));
      await this.store.inbox.insertOrGet({ target: taskId, triggerId: trigger.id });
      if (task.status === "waiting" || task.status === "pending")
        await this.store.tasks.transition(taskId, task.status, "active");
    });
    this.events.emit({
      scope: taskId,
      kind: "continuation",
      summary: `任务尚未提交结果，自动继续收尾（${attempt}/${MAX_RESULT_FOLLOWUPS}）`,
      payload: {
        runId: run.id,
        attempt,
        truncatedOutputChars: truncated?.partialOutput?.length ?? 0,
      },
    });
    return true;
  }

  async notifyOperationComplete(operationId: string): Promise<void> {
    const op = await this.store.operations.get(operationId);
    if (!op) return;
    const externalId = `operation:${operationId}`;
    if (await this.store.triggers.findByExternal("system", externalId)) return;

    await this.store.transaction(async () => {
      const trigger = await this.store.triggers.insert({
        source: "system",
        externalId,
        threadId: null,
        actorId: "system",
        payloadRef: `op:${operationId}`,
        preview: `Operation ${operationId} ${op.status} (exit ${op.exitCode})`,
        status: "routed",
      });
      await this.store.inbox.insertOrGet({
        target: op.taskId,
        triggerId: trigger.id,
      });
    });
  }
}

function orderInbox(items: InboxItem[]): InboxItem[] {
  const steer = items.filter((i) => i.steer);
  const rest = items.filter((i) => !i.steer);
  return [...steer, ...rest];
}

export function buildResultFollowupPrompt(
  agentType: AgentType,
  attempt: number,
  max: number,
  truncatedOutput?: string,
): string {
  const prefix = `Your previous Run ended without submitting a Task result. This is automatic follow-up ${attempt}/${max}. Continue the original goal using the existing workspace and conversation; do not repeat completed side effects.`;
  const submit =
    agentType === "pi"
      ? `If the work is finished, call the _submit_result tool now with a JSON object whose fields are at the top level, for example {"outcome":"completed","notice":"Short user-facing outcome","summary":"Your full findings and evidence"} (add "handoff" when routing the next stage). Do not wrap the JSON in an "arguments" field and do not invoke _submit_result as a shell/CLI command.`
      : `If the work is finished, call the cli tool now with _submit_result --outcome completed --notice 'Short user-facing outcome' --summary 'Your full findings and evidence'.`;
  const continuation = truncatedOutput?.trim()
    ? `\n\n## Your previous output before the response was truncated\n${truncatedOutput.trim().slice(0, 4000)}\nContinue from this output in the existing workspace. Do not repeat already completed side effects. Call the submit tool as soon as the remaining work is done.`
    : "";
  return `${prefix} ${submit} A prose answer alone does not finish the Task. Use needs_input only if you need a specific answer from the user, and include the question in notice and summary. Use failed if you cannot proceed. Before any shell command, probe the environment and confirm the working path (the shell is Linux bash inside the AgentOS VM, not PowerShell). ${QUESTION_HINT} Reply in the user's language.${continuation}`;
}

export function buildWorkerPrompt(
  systemPrompt: string,
  skills: string[],
  agentType: AgentType,
  mcpTools: readonly McpToolDescriptor[] = [],
  workspacePath?: string,
  vmWorkspacePath = "/workspace",
): string {
  const skillLines =
    skills.length === 0
      ? ""
      : agentType === "pi"
        ? `\n\nAvailable skills (Pi loads them into the system prompt; use the read tool on the listed SKILL.md files):\n${skills.map((s) => `- ${s}`).join("\n")}`
        : `\n\nAvailable skills (use _skill through cli, or read the snapshot files listed by Pizza):\n${skills.map((s) => `- ${s}`).join("\n")}`;
  const workspaceLines = `\n\nRuntime workspace: the host workspace is ${workspacePath ?? "(task workspace)"}; inside the AgentOS VM it is mounted at ${vmWorkspacePath} (skills are read-only at /skills). Use ${vmWorkspacePath} as the explicit working path in shell commands.`;
  const shellProtocol = `\n\nShell execution protocol: the shell is Linux bash inside the AgentOS VM regardless of host OS — never use PowerShell cmdlets (Get-ChildItem, Format-Table, Select-Object, etc.) and never assume Windows paths. Before executing any shell command, first run a lightweight environment probe (for example \`pwd && echo "$SHELL" && uname -s && ls\`) to confirm the OS, shell, available tools and actual working directory; then pass or cd to the explicit working path ${vmWorkspacePath}. Check that a path exists instead of assuming it.`;
  const explorationProtocol = `\n\nExploration protocol: before calling any tools, list a short 3-step plan. Locate code with a search/grep-style query first and read only the relevant file sections (offset/limit); never read whole files when a targeted range is enough. Do not repeat a tool call with identical arguments — reuse the earlier output already in this conversation; large tool results are truncated, so request precise ranges instead of re-reading everything.`;
  const toolInterface =
    agentType === "pi"
      ? `Tool interface: use Pi tools (read/write/edit and, when authorized, bash). File and shell operations run inside an AgentOS VM; prefer relative paths under the workspace (mounted at ${vmWorkspacePath}). Available skills are listed in the system prompt and mounted read-only at /skills. Submit the final result with the _submit_result tool: pass a JSON object whose fields are the tool's top-level arguments — outcome (completed/failed/needs_input), notice, and summary, plus optional artifacts, artifactTypes, questions, and handoff when needed. Do not wrap the JSON in an "arguments" field, and do not invoke _submit_result as a shell/CLI command. A prose answer does not finish the Task: call _submit_result before ending your turn. Use needs_input only for a concrete question that requires a user answer. ${QUESTION_HINT}`
      : `Tool interface: the only model tool is Pizza native cli. Use _read/_write/_edit for file operations, _skill list/load/read for skills, and authorized shell commands for execution. File and shell operations run inside an AgentOS VM; prefer relative paths under the workspace (mounted at ${vmWorkspacePath}), and skills are mounted read-only at /skills. cli.timeout is in milliseconds and commands wait for completion. Submit results with _submit_result --outcome completed --notice TEXT --summary TEXT; choose failed or needs_input when appropriate. A prose answer does not finish the Task: invoke _submit_result through cli before ending your turn. Use needs_input only for a concrete question that requires a user answer. ${QUESTION_HINT} Quote text values. Run _submit_result --help for JSON/heredoc input. It is always available.`;
  const mcpLines = mcpTools.length
    ? `\n\nAvailable MCP tools (call directly by name with a JSON object of arguments):\n${mcpTools.map((tool) => `- ${tool.exposedName} (MCP server ${tool.server}): ${tool.description ?? tool.name}`).join("\n")}`
    : "";
  return `${systemPrompt}\n\n${toolInterface}${workspaceLines}${shellProtocol}${explorationProtocol}${skillLines}${mcpLines}`;
}

function formatWorkerBatch(
  rows: { item: InboxItem; trigger: Trigger }[],
): string {
  return rows
    .map(({ item, trigger }) => {
      const flag = item.steer ? " [STEER]" : "";
      return `-${flag} trigger=${trigger.id} source=${trigger.source}: ${trigger.preview}`;
    })
    .join("\n");
}
