import { t as tr, useLocale } from "../i18n";
import type { InboundMessage } from "../api";
import {
  ArrowUpRightIcon,
  ArrowRightIcon,
  ArrowsSplitIcon,
  PaperPlaneTiltIcon,
  RobotIcon,
} from "@phosphor-icons/react";
import { SourceIcon } from "./shared";
import { sourceName, shortId, time } from "../lib/presentation";

function deliveryStatusLabel(status: string) {
  switch (status) {
    case "pending":
      return tr("delivery.status.pending");
    case "sending":
      return tr("delivery.status.sending");
    case "sent":
      return tr("delivery.status.sent");
    case "failed":
      return tr("delivery.status.failed");
    case "unknown":
      return tr("delivery.status.unknown");
    default:
      return status;
  }
}

export function MessageList({
  messages,
  onTask,
}: {
  messages: InboundMessage[];
  onTask: (id: string) => void;
}) {
  useLocale();
  return (
    <div className="message-list">
      {messages.map((m) => (
        <div className="message-row" key={m.id}>
          <span className={`message-avatar source-${m.source}`}>
            <SourceIcon source={m.source} size={20} />
          </span>
          <div className="message-body">
            <div className="message-meta">
              <b>{sourceName(m.source) ?? m.source}</b>
              <span>{m.actorId ?? tr("connections.externalSender")}</span>
              <time>{time(m.createdAt, true)}</time>
            </div>
            <p>{m.preview}</p>
            <div className="message-route">
              <code title={m.threadId ?? m.externalId}>
                {m.threadId ?? m.externalId}
              </code>
              <ArrowRightIcon size={13} />
              {!m.routes.length ? (
                <span className="tag">
                  {m.status === "ignored"
                    ? tr("connections.ignored")
                    : tr("connections.unassigned")}
                </span>
              ) : (
                m.routes.map((route, index) =>
                  route.kind === "status" ? (
                    <span
                      className={`tag delivery-status delivery-${route.status}`}
                      key={`${route.target}-${index}`}
                    >
                      <PaperPlaneTiltIcon size={12} />
                      {route.label ?? route.target}
                      · {deliveryStatusLabel(route.status)}
                    </span>
                  ) : route.target === "router" || route.kind === "router" ? (
                    <span className="tag orange" key={`${route.target}-${index}`}>
                      <ArrowsSplitIcon size={12} />
                      Router
                    </span>
                  ) : route.kind === "worker" ? (
                    <button
                      className="tag clickable"
                      key={`${route.target}-${index}`}
                      onClick={() => onTask(route.target)}
                      title={`${route.workerId ?? route.label ?? route.target} · ${shortId(route.target)}`}
                    >
                      <RobotIcon size={12} />
                      {tr("connections.forwardedToWorker")}{" "}
                      {route.workerId ?? route.label ?? route.target}
                      {" · #"}
                      {shortId(route.target)}
                      <ArrowUpRightIcon size={11} />
                    </button>
                  ) : (
                    <button
                      className="tag clickable"
                      key={`${route.target}-${index}`}
                      onClick={() => onTask(route.target)}
                    >
                      <RobotIcon size={12} />
                      Task #{shortId(route.target)}
                      <ArrowUpRightIcon size={11} />
                    </button>
                  ),
                )
              )}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}
