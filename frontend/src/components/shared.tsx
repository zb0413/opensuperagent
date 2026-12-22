import { t as tr, useLocale } from "../i18n";
import type { ReactNode } from "react";
import {
  ArrowUpRightIcon,
  ArrowsSplitIcon,
  CheckCircleIcon,
  ClockIcon,
  CircleNotchIcon,
  CodeIcon,
  GitBranchIcon,
  XCircleIcon,
  TerminalWindowIcon,
  GithubLogoIcon,
  PaperPlaneTiltIcon,
  WebhooksLogoIcon,
  PlugsIcon,
  WarningCircleIcon,
} from "@phosphor-icons/react";
import type { JournalEvent, TaskStatus } from "../api";
import { Button } from "./ui/button";
import { statusLabels, shortId, shortRunId, time } from "../lib/presentation";
export function SourceIcon({
  source,
  size = 18,
}: {
  source: string;
  size?: number;
}) {
  useLocale();
  const Icon =
    source === "console"
      ? TerminalWindowIcon
      : source === "github"
        ? GithubLogoIcon
        : source === "feishu"
          ? PaperPlaneTiltIcon
          : source === "webhook"
            ? WebhooksLogoIcon
            : source === "router"
              ? ArrowsSplitIcon
              : source === "handoff"
                ? GitBranchIcon
                : source === "delivery"
                  ? PaperPlaneTiltIcon
                  : PlugsIcon;
  return <Icon size={size} />;
}
export function Status({ status }: { status: TaskStatus }) {
  useLocale();
  const Icon =
    status === "completed"
      ? CheckCircleIcon
      : status === "failed"
        ? XCircleIcon
        : status === "active"
          ? CircleNotchIcon
          : ClockIcon;
  return (
    <span className={`status status-${status}`}>
      <Icon size={14} className={status === "active" ? "spin" : ""} />
      {tr(statusLabels[status])}
    </span>
  );
}
export function EmptyState({
  title,
  children,
  action,
}: {
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  useLocale();
  return (
    <div className="empty-state">
      <div className="empty-glyph">
        <PlugsIcon size={24} />
      </div>
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}
export function PageHeading({
  eyebrow,
  title,
  description,
  action,
}: {
  eyebrow: string;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  useLocale();
  return (
    <div className="page-heading">
      <div>
        <div className="page-eyebrow">{eyebrow}</div>
        <h1>{title}</h1>
        <p>{tr(description)}</p>
      </div>
      {action}
    </div>
  );
}
export function SectionTitle({
  title,
  meta,
  action,
}: {
  title: string;
  meta?: ReactNode;
  action?: ReactNode;
}) {
  useLocale();
  return (
    <div className="section-title">
      <div>
        <h2>{title}</h2>
        {meta && <span>{meta}</span>}
      </div>
      {action}
    </div>
  );
}
type PayloadRecord = Record<string, unknown>;

function payloadRecord(value: unknown): PayloadRecord | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as PayloadRecord)
    : null;
}

const TOOL_DETAIL_CHARS = 4000;

function toolText(value: unknown): { text: string; truncated: boolean } {
  let text: string;
  if (typeof value === "string") text = value;
  else {
    try {
      text = JSON.stringify(value, null, 2) ?? String(value);
    } catch {
      text = String(value);
    }
  }
  if (text.length <= TOOL_DETAIL_CHARS) return { text, truncated: false };
  return { text: `${text.slice(0, TOOL_DETAIL_CHARS)}\n…`, truncated: true };
}

function callToolName(event: JournalEvent): string {
  const arrow = event.summary.indexOf(" → ");
  return arrow > 0 ? event.summary.slice(0, arrow) : event.summary;
}

type ToolFeedItem = {
  id: string;
  name: string;
  createdAt: string;
  args: unknown;
  hasArgs: boolean;
  result: unknown;
  hasResult: boolean;
  isError: boolean;
};

type FeedItem =
  | { type: "event"; event: JournalEvent }
  | { type: "tool"; item: ToolFeedItem };

function toolValue(payload: PayloadRecord): unknown {
  if (Object.hasOwn(payload, "result")) return payload.result;
  return payload.details ?? payload;
}

function buildToolFeed(events: JournalEvent[]): FeedItem[] {
  const byCall = new Map<string, JournalEvent[]>();
  const byName = new Map<string, JournalEvent[]>();
  const used = new Set<string>();
  const push = (
    map: Map<string, JournalEvent[]>,
    key: string,
    event: JournalEvent,
  ) => {
    const list = map.get(key);
    if (list) list.push(event);
    else map.set(key, [event]);
  };
  const nameKey = (name: string, runId: unknown) =>
    `${typeof runId === "string" ? runId : ""}:${name}`;
  const take = (key: string, map: Map<string, JournalEvent[]>) => {
    const list = map.get(key);
    if (!list) return null;
    while (list.length) {
      const candidate = list.shift()!;
      if (!used.has(candidate.id)) {
        used.add(candidate.id);
        return candidate;
      }
    }
    return null;
  };

  for (const event of events) {
    if (event.kind !== "tool_result") continue;
    const payload = payloadRecord(event.payload);
    const callId = payload?.toolCallId;
    if (typeof callId === "string" && callId) push(byCall, callId, event);
    push(byName, nameKey(callToolName(event), payload?.runId), event);
  }

  const items: FeedItem[] = [];
  for (const event of events) {
    if (event.kind === "pump") continue;
    if (event.kind === "tool") {
      const payload = payloadRecord(event.payload);
      const callId = payload?.toolCallId;
      const result =
        (typeof callId === "string" && callId ? take(callId, byCall) : null) ??
        take(nameKey(callToolName(event), payload?.runId), byName);
      const resultPayload = payloadRecord(result?.payload);
      items.push({
        type: "tool",
        item: {
          id: event.id,
          name: callToolName(event),
          createdAt: event.createdAt,
          args: payload?.args,
          hasArgs: !!payload && Object.hasOwn(payload, "args"),
          result: resultPayload ? toolValue(resultPayload) : null,
          hasResult: !!result,
          isError: resultPayload?.isError === true,
        },
      });
      continue;
    }
    if (event.kind === "tool_result") {
      if (used.has(event.id)) continue;
      const payload = payloadRecord(event.payload);
      items.push({
        type: "tool",
        item: {
          id: event.id,
          name: callToolName(event),
          createdAt: event.createdAt,
          args: undefined,
          hasArgs: false,
          result: payload ? toolValue(payload) : null,
          hasResult: true,
          isError: payload?.isError === true,
        },
      });
      continue;
    }
    items.push({ type: "event", event });
  }
  return items;
}

export function EventFeed({
  events,
  onTask,
  compact = false,
  showToolDetails = false,
}: {
  events: JournalEvent[];
  onTask: (id: string) => void;
  compact?: boolean;
  showToolDetails?: boolean;
}) {
  useLocale();
  const visible: FeedItem[] =
    showToolDetails && !compact
      ? buildToolFeed(events).slice(0, 60)
      : events
          .filter((e) => !["pump", "tool_result"].includes(e.kind))
          .slice(0, compact ? 7 : 60)
          .map((event) => ({ type: "event" as const, event }));
  if (!visible.length)
    return (
      <EmptyState title={tr("shared.noActivity")}>
        {tr("shared.noActivityHint")}{" "}
      </EmptyState>
    );
  return (
    <div className={`event-feed ${compact ? "compact" : ""}`}>
      {visible.map((item) => {
        if (item.type === "tool") {
          const tool = item.item;
          const args = tool.hasArgs ? toolText(tool.args) : null;
          const result = tool.hasResult ? toolText(tool.result) : null;
          const status = tool.isError
            ? tr("shared.toolFailed")
            : tool.hasResult
              ? tr("shared.toolDone")
              : tr("shared.toolPending");
          return (
            <div
              className={`event-row event-tool-row ${tool.isError ? "is-error" : ""}`}
              key={tool.id}
            >
              <span
                className={`event-mark ${tool.isError ? "failed" : tool.hasResult ? "teal" : "gold"}`}
              >
                <CodeIcon size={13} />
              </span>
              <div className="event-copy">
                <div className="event-meta">
                  <b>
                    {tr("shared.toolCall")} · {tool.name}
                  </b>
                  <time>{time(tool.createdAt)}</time>
                </div>
                <span
                  className={`event-tool-status ${tool.isError ? "is-error" : tool.hasResult ? "is-done" : "is-pending"}`}
                >
                  {status}
                </span>
                {args && (
                  <div className="event-tool-block">
                    <span className="event-tool-label">
                      {tr("shared.toolArgs")}
                    </span>
                    <pre className="event-tool-json">{args.text}</pre>
                    {args.truncated && (
                      <small>{tr("shared.toolTruncated")}</small>
                    )}
                  </div>
                )}
                {result && (
                  <div className="event-tool-block">
                    <span className="event-tool-label">
                      {tr("shared.toolResult")}
                    </span>
                    <pre
                      className={`event-tool-json ${tool.isError ? "is-error" : ""}`}
                    >
                      {result.text}
                    </pre>
                    {result.truncated && (
                      <small>{tr("shared.toolTruncated")}</small>
                    )}
                  </div>
                )}
              </div>
            </div>
          );
        }
        const event = item.event;
        const isWarning = event.kind === "warning";
        const isTask = event.scope.startsWith("task_");
        const isRouter = event.scope === "router";
        const eventRunId = (() => {
          const value = payloadRecord(event.payload)?.runId;
          return typeof value === "string" && value ? shortRunId(value) : null;
        })();
        return (
          <div className={`event-row ${isWarning ? "event-warning" : ""}`} key={event.id}>
            <span
              className={`event-mark ${isWarning ? "warning" : isRouter ? "orange" : isTask ? "teal" : "gray"}`}
            >
              {isWarning ? (
                <WarningCircleIcon size={13} />
              ) : isRouter ? (
                "R"
              ) : isTask ? (
                "W"
              ) : (
                "S"
              )}
            </span>
            <div className="event-copy">
              <div className="event-meta">
                <b>{isRouter ? "Router" : isTask ? "Worker" : "System"}</b>
                {eventRunId && <code>{tr("common.runId")}: {eventRunId}</code>}
                <time>{time(event.createdAt)}</time>
              </div>
              <p title={event.summary}>{event.summary}</p>
              {isTask && (
                <Button
                  variant="link"
                  className="event-task"
                  onClick={() => onTask(event.scope)}
                >
                  {tr("common.taskId")}: #{shortId(event.scope)}{" "}
                  <ArrowUpRightIcon size={12} />
                </Button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
