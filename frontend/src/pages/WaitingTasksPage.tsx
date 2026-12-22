import { t as tr, useLocale } from "../i18n";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import {
  api,
  type Overview,
  type TaskAnswer,
  type TaskFlow,
  type TaskQuestion,
  type TaskStatus,
} from "../api";
import {
  ArrowUpRightIcon,
  CaretRightIcon,
  ChatCircleIcon,
  CircleNotchIcon,
  ClockIcon,
  GitBranchIcon,
  MagnifyingGlassIcon,
  PaperPlaneTiltIcon,
  RobotIcon,
} from "@phosphor-icons/react";
import { Button } from "../components/ui/button";
import {
  useWorkspaceFiles,
  type WorkspaceFileSelection,
} from "../components/workspace/useWorkspaceFiles";
import { WorkspaceFileList } from "../components/workspace/WorkspaceFileList";
import { WorkspaceFilePreview } from "../components/workspace/WorkspaceFilePreview";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../components/ui/dialog";
import {
  EmptyState,
  PageHeading,
  SourceIcon,
  Status,
} from "../components/shared";
import { shortId, sourceName, time } from "../lib/presentation";
import { buildHandoffTargets } from "../lib/handoffTargets";

interface TimelineItem {
  id: string;
  kind: "user" | "assistant" | "activity";
  at: string;
  text: string;
}

function buildTimeline(flow: TaskFlow): TimelineItem[] {
  const conversations: TimelineItem[] = [];
  for (const run of flow.runs)
    for (const input of run.inputs)
      if (input.preview)
        conversations.push({
          id: `input-${input.id}`,
          kind: "user",
          at: input.createdAt ?? run.createdAt,
          text: input.preview,
        });
  for (const delivery of flow.deliveries)
    conversations.push({
      id: `reply-${delivery.id}`,
      kind: "assistant",
      at: delivery.createdAt,
      text: delivery.content,
    });
  const activities: TimelineItem[] = [];
  for (const event of flow.journal.slice(-12))
    activities.push({
      id: `event-${event.id}`,
      kind: "activity",
      at: event.createdAt,
      text: event.summary,
    });
  return [
    ...conversations.sort((a, b) => a.at.localeCompare(b.at)).slice(-14),
    ...activities,
  ].sort((a, b) => a.at.localeCompare(b.at));
}

export function WaitingTasksPage({
  data,
  refresh,
  notify,
  onTask,
  embedded = false,
}: {
  data: Overview;
  refresh: () => Promise<void>;
  notify: (text: string, error?: boolean) => void;
  onTask: (id: string) => void;
  embedded?: boolean;
}) {
  useLocale();
  const queueTasks = useMemo(
    () =>
      data.tasks
        .filter((task) => task.status === "waiting" || task.status === "active")
        .sort((a, b) => {
          if (a.status !== b.status) return a.status === "waiting" ? -1 : 1;
          return b.updatedAt.localeCompare(a.updatedAt);
        }),
    [data.tasks],
  );
  const waitingCount = queueTasks.filter(
    (task) => task.status === "waiting",
  ).length;
  const runningCount = queueTasks.length - waitingCount;
  const handoffTeams = useMemo(
    () => buildHandoffTargets(data.teams ?? [], data.definitions ?? []),
    [data.teams, data.definitions],
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [draft, setDraft] = useState("");
  const [answers, setAnswers] = useState<Record<string, string | string[]>>({});
  const [submittingAnswers, setSubmittingAnswers] = useState(false);
  const [answersSubmitted, setAnswersSubmitted] = useState(false);
  const [sending, setSending] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [confirmingCompletion, setConfirmingCompletion] = useState(false);
  const [handoffOpen, setHandoffOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [handoffTeamId, setHandoffTeamId] = useState<string | null>(null);
  const [handoffSubmitting, setHandoffSubmitting] = useState(false);
  const [createdTask, setCreatedTask] = useState<{
    id: string;
    status: TaskStatus;
  } | null>(null);
  const [flow, setFlow] = useState<TaskFlow | null>(null);
  const [loadedId, setLoadedId] = useState("");
  const [error, setError] = useState("");
  const [detailsOpen, setDetailsOpen] = useState(
    () => queueTasks[0]?.status !== "active",
  );
  const request = useRef(0);

  const activeId =
    selectedId && queueTasks.some((task) => task.id === selectedId)
      ? selectedId
      : (queueTasks[0]?.id ?? null);
  const selected = queueTasks.find((task) => task.id === activeId) ?? null;
  const isWaiting = selected?.status === "waiting";
  const workspace = useWorkspaceFiles({
    taskId: activeId,
    tasksStamp: data.generatedAt,
    notify,
    defaultTab: "changes",
    silentRefresh: true,
  });
  const questions: TaskQuestion[] = !isWaiting ? [] : (() => {
    const stored = (selected?.result?.questions ?? []).filter((question) =>
      question?.prompt?.trim(),
    );
    const normalized = stored.map((question) => {
      const options = (question.options ?? []).filter(Boolean);
      const selectable =
        (question.type === "single" || question.type === "multi") &&
        options.length >= 2;
      return {
        ...question,
        type: selectable ? question.type : "text",
        ...(selectable ? { options } : { options: undefined }),
      };
    });
    if (normalized.length) return normalized;
    return [
      {
        id: "notice",
        type: "text",
        prompt: selected?.result?.notice?.trim() || tr("waiting.askFallback"),
        required: true,
      },
    ];
  })();
  const hasQuestions = questions.length > 0;
  const answersReady =
    !hasQuestions ||
    answersSubmitted ||
    (selected?.result?.answers?.length ?? 0) > 0;
  const visibleFlow = flow?.task.id === activeId ? flow : null;
  const loading = !!activeId && loadedId !== activeId;
  const timeline = visibleFlow ? buildTimeline(visibleFlow) : [];
  const activities = timeline.filter((item) => item.kind === "activity");
  const firstActivityIndex = timeline.findIndex(
    (item) => item.kind === "activity",
  );
  const visibleTasks = queueTasks.filter((task) =>
    `${task.objective} ${task.id} ${task.result?.notice ?? ""}`
      .toLowerCase()
      .includes(search.toLowerCase()),
  );
  const detailMeta = selected ? (
    <span className="inline-meta">
      <SourceIcon source={selected.source} size={15} />
      {sourceName(selected.source)}
      <span>·</span>
      <RobotIcon size={14} />
      {selected.definition.id}
      <span>·</span>
      {selected.runCount}
      {" "}{tr("common.count.runs")}{" "}
      <span>·</span>
      {time(selected.updatedAt, true)}
    </span>
  ) : null;

  useEffect(() => {
    if (!activeId) return;
    const id = ++request.current;
    let disposed = false;
    const load = async () => {
      try {
        const result = await api.flow(activeId);
        if (!disposed && request.current === id) {
          setFlow(result);
          setError("");
        }
      } catch (e) {
        if (!disposed && request.current === id) setError(String(e));
      } finally {
        if (!disposed && request.current === id) setLoadedId(activeId);
      }
    };
    void load();
    const timer = setInterval(() => void load(), 4000);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [activeId]);

  async function send(event?: FormEvent) {
    event?.preventDefault();
    const text = draft.trim();
    if (!text || !activeId || sending) return;
    setSending(true);
    try {
      await api.message(activeId, text);
      setDraft("");
      notify(tr("waiting.sent"));
      setFlow(await api.flow(activeId));
      await refresh();
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), true);
    } finally {
      setSending(false);
    }
  }

  async function submitAnswers() {
    if (!activeId || submittingAnswers || !questions.length) return;
    const missing = questions.find(
      (question) =>
        question.required &&
        !(Array.isArray(answers[question.id])
          ? (answers[question.id] as string[]).length
          : String(answers[question.id] ?? "").trim()),
    );
    if (missing) {
      notify(tr("waiting.answerRequired", { v0: missing.prompt }), true);
      return;
    }
    const payload: TaskAnswer[] = questions
      .map((question) => ({ id: question.id, value: answers[question.id] }))
      .filter((answer): answer is TaskAnswer => answer.value !== undefined);
    setSubmittingAnswers(true);
    try {
      const result = await api.answer(activeId, payload);
      setAnswersSubmitted(true);
      notify(
        result.resumed ? tr("waiting.answersResumed") : tr("waiting.answersSaved"),
      );
      setSelectedId(null);
      setDraft("");
      setAnswers({});
      setAnswersSubmitted(false);
      await refresh();
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), true);
    } finally {
      setSubmittingAnswers(false);
    }
  }

  async function confirm() {
    if (!activeId || confirming || sending || !answersReady) return;
    setConfirming(true);
    try {
      const result = await api.handoff(activeId);
      if (result.taskId)
        setCreatedTask({ id: result.taskId, status: "pending" });
      notify(
        result.created ? tr("waiting.forwarded") : tr("waiting.alreadyForwarded"),
      );
      await refresh();
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), true);
    } finally {
      setConfirming(false);
    }
  }

  async function confirmCompletion() {
    if (!activeId || confirmingCompletion || sending) return;
    setConfirmingCompletion(true);
    try {
      await api.confirmTask(activeId);
      notify(tr("waiting.completionConfirmed"));
      await refresh();
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), true);
    } finally {
      setConfirmingCompletion(false);
    }
  }

  function openHandoff() {
    const deferred = selected?.result?.handoff?.targetDefinition;
    const preferred = handoffTeams.find((team) => team.definitionId === deferred);
    setHandoffTeamId((preferred ?? handoffTeams[0])?.teamId ?? null);
    setHandoffOpen(true);
  }

  function openPreview(selection: WorkspaceFileSelection) {
    workspace.openFile(selection);
    setPreviewOpen(true);
  }

  function closePreview() {
    setPreviewOpen(false);
    workspace.closeFile();
  }

  async function submitHandoff() {
    const team = handoffTeams.find((candidate) => candidate.teamId === handoffTeamId);
    const taskId = activeId;
    const deferred = selected?.result?.handoff;
    if (!taskId || !team || handoffSubmitting) return;
    setHandoffSubmitting(true);
    try {
      await api.confirmTask(taskId);
      const result = await api.handoff(taskId, {
        targetDefinition: team.definitionId,
        ...(deferred?.objective ? { objective: deferred.objective } : {}),
        ...(typeof deferred?.artifactIndex === "number"
          ? { artifactIndex: deferred.artifactIndex }
          : {}),
      });
      if (result.taskId)
        setCreatedTask({ id: result.taskId, status: "pending" });
      notify(tr("waiting.handoffSubmitted", { v0: team.teamId }));
      setHandoffOpen(false);
      await refresh();
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), true);
    } finally {
      setHandoffSubmitting(false);
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      void send();
    }
  }

  return (
    <>
      {!embedded && (
        <PageHeading
          eyebrow="WAITING TASKS"
          title={tr("waiting.title")}
          description="waiting.description"
          action={
            <div className="waiting-counts">
              <span className="subtle-tag waiting-count status-waiting">
                <ClockIcon size={14} />
                {waitingCount} {tr("status.waiting")}
              </span>
              <span className="subtle-tag waiting-count status-active">
                <CircleNotchIcon className="spin" size={14} />
                {runningCount} {tr("status.active")}
              </span>
            </div>
          }
        />
      )}
      <section className="waiting-layout">
        <aside className="aichat-panel">
          <div className="aichat-panel-head">
            <span>{tr("waiting.listTitle")}</span>
            <span className="subtle-tag">{queueTasks.length}</span>
          </div>
          <div className="search-input aichat-search">
            <MagnifyingGlassIcon size={16} />
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={tr("waiting.search")}
              aria-label={tr("waiting.search")}
            />
          </div>
          <div className="aichat-session-list">
            {visibleTasks.map((task) => (
              <button
                key={task.id}
                className={`aichat-session${task.id === activeId ? " selected" : ""}`}
                onClick={() => {
                  setSelectedId(task.id);
                  setCreatedTask(null);
                  setDraft("");
                  setAnswers({});
                  setAnswersSubmitted((task.result?.answers?.length ?? 0) > 0);
                  setDetailsOpen(task.status !== "active");
                  setPreviewOpen(false);
                  workspace.closeFile();
                }}
              >
                <span className="aichat-session-top">
                  <strong>{task.objective}</strong>
                  <Status status={task.status} />
                </span>
                <span
                  className={`waiting-session-question${task.status === "active" ? " running" : ""}`}
                >
                  {task.status === "active"
                    ? task.result?.summary || tr("waiting.runningHint")
                    : task.result?.notice || tr("waiting.askFallback")}
                </span>
                <span className="aichat-session-meta">
                  <span>#{shortId(task.id)}</span>
                  <span>{time(task.updatedAt, true)}</span>
                </span>
              </button>
            ))}
            {!visibleTasks.length && (
              <EmptyState
                title={
                  queueTasks.length
                    ? tr("waiting.noMatch")
                    : tr("waiting.empty")
                }
              >
                {queueTasks.length
                  ? tr("tasks.tryOther")
                  : tr("waiting.emptyHint")}
              </EmptyState>
            )}
          </div>
        </aside>
        <section className="aichat-panel aichat-thread waiting-detail waiting-middle">
          <details
            className="waiting-details"
            open={detailsOpen}
            onToggle={(event) => setDetailsOpen(event.currentTarget.open)}
          >
            <summary className="waiting-details-summary">
              <span>{tr("waiting.details")}</span>
              <CaretRightIcon size={14} aria-hidden="true" />
            </summary>
            <header className="aichat-thread-head">
              <div className="waiting-detail-head">
                <div className="waiting-detail-head-row">
                  <small>{tr("waiting.detailEyebrow")}</small>
                  {createdTask && (
                    <span className="created-task">
                      <Status status={createdTask.status} />
                      <button
                        type="button"
                        className="created-task-link"
                        onClick={() => onTask(createdTask.id)}
                      >
                        {tr("common.newTaskLink", {
                          v0: shortId(createdTask.id),
                        })}
                        <ArrowUpRightIcon size={13} />
                      </button>
                    </span>
                  )}
                  {selected && (
                    <div className="aichat-thread-actions">
                      <Status status={selected.status} />
                      <Button variant="ghost" size="sm" onClick={openHandoff}>
                        <GitBranchIcon />
                        {tr("waiting.handoff")}
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => onTask(selected.id)}>
                        <ArrowUpRightIcon />
                        {tr("aichat.openTask")}
                      </Button>
                    </div>
                  )}
                </div>
                <h2 title={selected?.objective}>
                  {selected ? selected.objective : tr("waiting.selectTask")}
                </h2>
              </div>
            </header>
          {!selected && (
            <div className="aichat-empty">
              <ChatCircleIcon size={38} />
              <p>{tr("waiting.selectTask")}</p>
            </div>
          )}
          {selected && (
            <>
              <div className="aichat-messages">
                {isWaiting ? (
                <div className="waiting-question">
                  <h3>{tr("waiting.askTitle")}</h3>
                  <p>{selected.result?.notice || tr("waiting.askFallback")}</p>
                  {hasQuestions && (
                    <div className="waiting-questions">
                      {questions.map((question) => (
                        <div className="waiting-question-item" key={question.id}>
                          <strong>
                            {question.prompt}
                            {question.required && (
                              <span className="waiting-required"> *</span>
                            )}
                          </strong>
                          {question.type === "single" && (
                            <div className="waiting-options">
                              {(question.options ?? []).map((option) => (
                                <label className="waiting-option" key={option}>
                                  <input
                                    type="radio"
                                    name={`question-${question.id}`}
                                    checked={answers[question.id] === option}
                                    onChange={() =>
                                      setAnswers((current) => ({
                                        ...current,
                                        [question.id]: option,
                                      }))
                                    }
                                  />
                                  <span>{option}</span>
                                </label>
                              ))}
                            </div>
                          )}
                          {question.type === "multi" && (
                            <div className="waiting-options">
                              {(question.options ?? []).map((option) => (
                                <label className="waiting-option" key={option}>
                                  <input
                                    type="checkbox"
                                    checked={((answers[question.id] as string[]) ?? []).includes(option)}
                                    onChange={(event) => {
                                      const current = (answers[question.id] as string[]) ?? [];
                                      setAnswers((all) => ({
                                        ...all,
                                        [question.id]: event.target.checked
                                          ? [...current, option]
                                          : current.filter((item) => item !== option),
                                      }));
                                    }}
                                  />
                                  <span>{option}</span>
                                </label>
                              ))}
                            </div>
                          )}
                          {question.type === "text" && (
                            <textarea
                              value={String(answers[question.id] ?? "")}
                              onChange={(event) =>
                                setAnswers((current) => ({
                                  ...current,
                                  [question.id]: event.target.value,
                                }))
                              }
                              placeholder={
                                question.placeholder ?? tr("waiting.answerPlaceholder")
                              }
                              rows={2}
                              aria-label={question.prompt}
                            />
                          )}
                        </div>
                      ))}
                      <div className="waiting-answers-actions">
                        <Button
                          disabled={submittingAnswers || answersSubmitted}
                          onClick={() => void submitAnswers()}
                        >
                          {submittingAnswers ? (
                            <CircleNotchIcon className="spin" />
                          ) : (
                            <PaperPlaneTiltIcon />
                          )}
                          {answersSubmitted
                            ? tr("waiting.answersSaved")
                            : tr("waiting.submitAnswers")}
                        </Button>
                      </div>
                    </div>
                  )}
                  {detailMeta}
                </div>
                ) : (
                  <div className="waiting-question waiting-running">
                    <h3 className="waiting-running-title">
                      <CircleNotchIcon className="spin" size={14} />
                      {tr("waiting.runningTitle")}
                    </h3>
                    <p>{selected.result?.summary || tr("waiting.runningHint")}</p>
                    {detailMeta}
                  </div>
                )}
                {isWaiting && selected.result?.awaitingConfirmation && !selected.result?.handoff && (
                  <div className="waiting-confirm">
                    <p className="muted">{tr("waiting.completionHint")}</p>
                    <Button
                      disabled={confirmingCompletion || sending}
                      onClick={() => void confirmCompletion()}
                    >
                      {confirmingCompletion ? (
                        <CircleNotchIcon className="spin" />
                      ) : (
                        <ArrowUpRightIcon />
                      )}
                      {confirmingCompletion
                        ? tr("waiting.completionConfirming")
                        : tr("waiting.completionConfirm")}
                    </Button>
                  </div>
                )}
                {isWaiting && selected.result?.handoff && (
                  <div className="waiting-confirm">
                    <p className="muted">
                      {answersReady
                        ? tr("waiting.confirmHint")
                        : tr("waiting.confirmAfterAnswers")}
                    </p>
                    <Button
                      disabled={confirming || sending || !answersReady}
                      onClick={() => void confirm()}
                    >
                      {confirming ? (
                        <CircleNotchIcon className="spin" />
                      ) : (
                        <ArrowUpRightIcon />
                      )}
                      {confirming
                        ? tr("waiting.confirming")
                        : tr("waiting.confirm")}
                    </Button>
                  </div>
                )}
                {error && (
                  <div className="error-banner" role="alert">
                    {error}
                  </div>
                )}
                {loading && !visibleFlow && (
                  <div className="aichat-empty">
                    <CircleNotchIcon className="spin" size={26} />
                    <p>{tr("waiting.loading")}</p>
                  </div>
                )}
                {timeline.map((item, index) => {
                  if (item.kind === "activity") {
                    if (index !== firstActivityIndex) return null;
                    return (
                      <details
                        className="aichat-message activity waiting-activities"
                        key={`activities-${activeId}`}
                      >
                        <summary>
                          <strong>
                            {tr("waiting.activityCount", {
                              v0: activities.length,
                            })}
                          </strong>
                          <CaretRightIcon size={13} aria-hidden="true" />
                        </summary>
                        <div className="waiting-activity-list">
                          {activities.map((activity) => (
                            <div className="waiting-activity" key={activity.id}>
                              <time>{time(activity.at, true)}</time>
                              <p>{activity.text}</p>
                            </div>
                          ))}
                        </div>
                      </details>
                    );
                  }
                  return (
                    <article className={`aichat-message ${item.kind}`} key={item.id}>
                      <div className="aichat-message-head">
                        <strong>{tr(`aichat.${item.kind}`)}</strong>
                        <time>{time(item.at, true)}</time>
                      </div>
                      <p>{item.text}</p>
                    </article>
                  );
                })}
              </div>
              {!hasQuestions && (
                <form className="aichat-composer" onSubmit={(event) => void send(event)}>
                  <textarea
                    value={draft}
                    onChange={(event) => setDraft(event.target.value)}
                    onKeyDown={onKeyDown}
                    placeholder={
                      isWaiting
                        ? tr("waiting.replyPlaceholder")
                        : tr("waiting.followUpPlaceholder")
                    }
                    aria-label={
                      isWaiting ? tr("waiting.reply") : tr("waiting.followUp")
                    }
                    rows={3}
                  />
                  <div className="aichat-composer-foot">
                    <span>{tr("aichat.sendHint")}</span>
                    <Button type="submit" disabled={sending || !draft.trim()}>
                      {sending ? (
                        <CircleNotchIcon className="spin" />
                      ) : (
                        <PaperPlaneTiltIcon />
                      )}
                      {sending
                        ? tr("aichat.sending")
                        : isWaiting
                          ? tr("waiting.reply")
                          : tr("waiting.followUp")}
                    </Button>
                  </div>
                </form>
              )}
            </>
          )}
          </details>
        </section>
        <div className="waiting-files">
          <aside className="aichat-panel aichat-results">
            <WorkspaceFileList
              files={workspace.files}
              tree={workspace.tree}
              tab={workspace.tab}
              selectedFile={workspace.selectedFile}
              loading={workspace.loading}
              refreshing={workspace.refreshing}
              hint={workspace.hint}
              onTabChange={workspace.switchTab}
              onOpenFile={openPreview}
              showHeader
              title={tr("waiting.filesTitle")}
            />
          </aside>
        </div>
      </section>
      <Dialog
        open={previewOpen && !!workspace.selectedFile}
        onOpenChange={(open) => {
          if (!open) closePreview();
        }}
      >
        <DialogContent
          className="waiting-preview-dialog"
          showCloseButton={false}
        >
          <DialogTitle className="sr-only">{tr("waiting.previewTitle")}</DialogTitle>
          <WorkspaceFilePreview
            selectedFile={workspace.selectedFile}
            fileView={workspace.fileView}
            fileLoading={workspace.fileLoading}
            onClose={closePreview}
            showHeader
            title={tr("waiting.previewTitle")}
          />
        </DialogContent>
      </Dialog>
      <Dialog
        open={handoffOpen}
        onOpenChange={(open) => {
          if (!handoffSubmitting) setHandoffOpen(open);
        }}
      >
        <DialogContent className="handoff-dialog-content">
          <DialogHeader>
            <DialogTitle>{tr("waiting.handoffTitle")}</DialogTitle>
            <DialogDescription>{tr("waiting.handoffHint")}</DialogDescription>
          </DialogHeader>
          <div className="handoff-target-groups">
            <div className="handoff-target-list">
              {handoffTeams.map((team) => (
                <button
                  type="button"
                  key={team.teamId}
                  className={`handoff-target${handoffTeamId === team.teamId ? " selected" : ""}`}
                  aria-pressed={handoffTeamId === team.teamId}
                  onClick={() => setHandoffTeamId(team.teamId)}
                >
                  <span className="handoff-target-icon">
                    <RobotIcon size={16} />
                  </span>
                  <span className="handoff-target-copy">
                    <strong>{team.teamId}</strong>
                    <small>{tr(team.description)}</small>
                  </span>
                </button>
              ))}
            </div>
            {!handoffTeams.length && (
              <div className="handoff-empty">{tr("waiting.handoffNoTargets")}</div>
            )}
          </div>
          <div className="handoff-dialog-actions">
            <Button
              variant="ghost"
              onClick={() => setHandoffOpen(false)}
              disabled={handoffSubmitting}
            >
              {tr("waiting.handoffCancel")}
            </Button>
            <Button
              onClick={() => void submitHandoff()}
              disabled={!handoffTeamId || handoffSubmitting}
            >
              {handoffSubmitting ? (
                <CircleNotchIcon className="spin" />
              ) : (
                <GitBranchIcon />
              )}
              {handoffSubmitting
                ? tr("waiting.handoffSubmitting")
                : tr("waiting.handoffConfirm")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
