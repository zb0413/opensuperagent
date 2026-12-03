import { t as tr, useLocale } from "../i18n";
import { useEffect, useRef, type FormEvent, type KeyboardEvent } from "react";
import type { Task, TaskFlow } from "../api";
import {
  ArrowUpRightIcon,
  CaretRightIcon,
  ChatCircleIcon,
  CircleNotchIcon,
  PaperPlaneTiltIcon,
} from "@phosphor-icons/react";
import { Button } from "./ui/button";
import { Status } from "./shared";
import { time } from "../lib/presentation";

interface TimelineItem {
  id: string;
  kind: "user" | "assistant" | "activity" | "result";
  at: string;
  text: string;
}

function buildTimeline(flow: TaskFlow): TimelineItem[] {
  const items: TimelineItem[] = [];
  if (flow.origin?.preview)
    items.push({
      id: `origin-${flow.origin.id}`,
      kind: "user",
      at: flow.origin.createdAt,
      text: flow.origin.preview,
    });
  for (const run of flow.runs)
    for (const input of run.inputs)
      if (input.preview)
        items.push({
          id: `input-${input.id}`,
          kind: "user",
          at: input.createdAt ?? run.createdAt,
          text: input.preview,
        });
  for (const delivery of flow.deliveries)
    items.push({
      id: `reply-${delivery.id}`,
      kind: "assistant",
      at: delivery.createdAt,
      text: delivery.content,
    });
  for (const event of flow.journal.slice(-20))
    items.push({
      id: `event-${event.id}`,
      kind: "activity",
      at: event.createdAt,
      text: event.summary,
    });
  if (flow.task.result?.summary)
    items.push({
      id: `result-${flow.task.id}`,
      kind: "result",
      at: flow.task.updatedAt,
      text: flow.task.result.summary,
    });
  return items.sort((a, b) => a.at.localeCompare(b.at));
}

export function AiChatThread({
  task,
  flow,
  loading,
  draft,
  sending,
  onDraft,
  onSend,
  onTask,
}: {
  task: Task | null;
  flow: TaskFlow | null;
  loading: boolean;
  draft: string;
  sending: boolean;
  onDraft: (value: string) => void;
  onSend: () => void;
  onTask: (id: string) => void;
}) {
  useLocale();
  const endRef = useRef<HTMLDivElement>(null);
  const timeline = flow ? buildTimeline(flow) : [];
  const activities = timeline.filter((item) => item.kind === "activity");
  const firstActivityIndex = timeline.findIndex(
    (item) => item.kind === "activity",
  );
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [timeline.length]);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onSend();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      onSend();
    }
  };
  return (
    <section className="aichat-panel aichat-thread">
      <header className="aichat-thread-head">
        <div>
          <small>{tr("aichat.conversation")}</small>
          <h2>{task ? task.objective : tr("aichat.newSession")}</h2>
        </div>
        {task && (
          <div className="aichat-thread-actions">
            <Status status={task.status} />
            <Button variant="ghost" size="sm" onClick={() => onTask(task.id)}>
              <ArrowUpRightIcon />
              {tr("aichat.openTask")}
            </Button>
          </div>
        )}
      </header>
      <div className="aichat-messages">
        {!task && (
          <div className="aichat-empty">
            <ChatCircleIcon size={38} />
            <p>{tr("aichat.selectSession")}</p>
          </div>
        )}
        {task && loading && !flow && (
          <div className="aichat-empty">
            <CircleNotchIcon className="spin" size={26} />
            <p>{tr("aichat.loadingConversation")}</p>
          </div>
        )}
        {task && !loading && !timeline.length && (
          <div className="aichat-empty">
            <ChatCircleIcon size={34} />
            <p>{tr("aichat.noMessages")}</p>
          </div>
        )}
        {timeline.map((item, index) => {
          if (item.kind === "activity") {
            if (index !== firstActivityIndex) return null;
            return (
              <details
                className="aichat-message activity waiting-activities"
                key={`activities-${item.id}`}
              >
                <summary>
                  <strong>
                    {tr("aichat.activityCount", { v0: activities.length })}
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
        <div ref={endRef} />
      </div>
      <form className="aichat-composer" onSubmit={submit}>
        <textarea
          value={draft}
          onChange={(event) => onDraft(event.target.value)}
          onKeyDown={onKeyDown}
          placeholder={
            task ? tr("aichat.composerPlaceholder") : tr("aichat.newPlaceholder")
          }
          aria-label={tr("aichat.send")}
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
            {sending ? tr("aichat.sending") : tr("aichat.send")}
          </Button>
        </div>
      </form>
    </section>
  );
}
