import { t as tr, useLocale } from "../i18n";
import type { InboundMessage } from "../api";
import {
  ArrowUpRightIcon,
  ArrowRightIcon,
  ArrowsSplitIcon,
  RobotIcon,
} from "@phosphor-icons/react";
import { SourceIcon } from "./shared";
import { sourceName, shortId, time } from "../lib/presentation";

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
                m.routes.map((route) =>
                  route.target === "router" ? (
                    <span className="tag orange" key={route.target}>
                      <ArrowsSplitIcon size={12} />
                      Router
                    </span>
                  ) : (
                    <button
                      className="tag clickable"
                      key={route.target}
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
