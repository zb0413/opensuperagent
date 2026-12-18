import {
  ArrowsSplitIcon,
  ArrowRightIcon,
  RobotIcon,
  ShieldCheckIcon,
} from "@phosphor-icons/react";
import {
  type InboxOverview as InboxOverviewData,
  type InboxOverviewItem,
  type RuntimeComponentKind,
} from "../api";
import { t as tr, useLocale } from "../i18n";
import { shortId, sourceName, time } from "../lib/presentation";
import { Button } from "./ui/button";
import { EmptyState, SectionTitle, SourceIcon } from "./shared";

function InboxTarget({
  item,
  onTask,
  onMessages,
}: {
  item: InboxOverviewItem;
  onTask: (id: string) => void;
  onMessages: (kind: RuntimeComponentKind) => void;
}) {
  useLocale();
  if (item.target === "router" || item.target === "watchdog") {
    const kind: RuntimeComponentKind = item.target;
    return (
      <button
        className="tag clickable"
        onClick={() => onMessages(kind)}
        title={tr(
          kind === "router"
            ? "overview.inboxTargetRouter"
            : "overview.inboxTargetWatchdog",
        )}
      >
        {kind === "router" ? (
          <ArrowsSplitIcon size={12} />
        ) : (
          <ShieldCheckIcon size={12} />
        )}
        {tr(
          kind === "router"
            ? "overview.inboxTargetRouter"
            : "overview.inboxTargetWatchdog",
        )}
      </button>
    );
  }
  return (
    <button
      className="tag clickable"
      onClick={() => onTask(item.target)}
      title={item.target}
    >
      <RobotIcon size={12} />
      {tr("overview.inboxTask", { v0: shortId(item.target) })}
    </button>
  );
}

const EMPTY_INBOX: InboxOverviewData = {
  total: 0,
  pending: 0,
  accepted: 0,
  done: 0,
  cancelled: 0,
  observed: 0,
  items: [],
};

export function InboxOverview({
  inbox,
  onTask,
  onMessages,
  onViewAll,
}: {
  inbox?: InboxOverviewData;
  onTask: (id: string) => void;
  onMessages: (kind: RuntimeComponentKind) => void;
  onViewAll: () => void;
}) {
  useLocale();
  const summary = inbox ?? EMPTY_INBOX;
  const items = Array.isArray(summary.items) ? summary.items : [];
  return (
    <section className="panel inbox-overview-panel">
      <SectionTitle
        title={tr("overview.inboxTitle")}
        meta={tr("overview.inboxMeta", {
          v0: summary.pending ?? 0,
          v1: summary.total ?? 0,
        })}
        action={
          <Button variant="ghost" size="sm" onClick={onViewAll}>
            {tr("overview.inboxViewAll")} <ArrowRightIcon />
          </Button>
        }
      />
      {items.length === 0 ? (
        <EmptyState title={tr("overview.inboxEmpty")}>
          {tr("overview.inboxEmptyHint")}
        </EmptyState>
      ) : (
        <div className="message-list inbox-overview-list">
          {items.map((item) => (
            <div className="message-row" key={item.id}>
              <span className={`message-avatar source-${item.source}`}>
                <SourceIcon source={item.source} size={18} />
              </span>
              <div className="message-body">
                <div className="message-meta">
                  <b>{sourceName(item.source) || item.source}</b>
                  <span className={`tag inbox-status inbox-status-${item.status}`}>
                    {tr(`overview.inboxStatus.${item.status}`)}
                  </span>
                  <InboxTarget
                    item={item}
                    onTask={onTask}
                    onMessages={onMessages}
                  />
                  {item.mode === "observe" && (
                    <span className="tag">{tr("overview.inboxObserve")}</span>
                  )}
                  {item.steer && (
                    <span className="tag orange">{tr("overview.inboxSteer")}</span>
                  )}
                  <time title={item.id}>{time(item.createdAt, true)}</time>
                </div>
                <p>{item.preview || item.externalId}</p>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
