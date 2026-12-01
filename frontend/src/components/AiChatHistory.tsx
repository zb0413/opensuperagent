import { t as tr, useLocale } from "../i18n";
import type { Task } from "../api";
import { MagnifyingGlassIcon } from "@phosphor-icons/react";
import { EmptyState, Status } from "./shared";
import { shortId, time } from "../lib/presentation";

export function AiChatHistory({
  tasks,
  selectedId,
  search,
  onSearch,
  onSelect,
}: {
  tasks: Task[];
  selectedId: string | null;
  search: string;
  onSearch: (value: string) => void;
  onSelect: (id: string) => void;
}) {
  useLocale();
  const sessions = [...tasks]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .filter((task) =>
      `${task.objective} ${task.id}`.toLowerCase().includes(search.toLowerCase()),
    );
  return (
    <aside className="aichat-panel aichat-history">
      <div className="aichat-panel-head">
        <span>{tr("aichat.history")}</span>
        <span className="subtle-tag">{tasks.length}</span>
      </div>
      <div className="search-input aichat-search">
        <MagnifyingGlassIcon size={16} />
        <input
          value={search}
          onChange={(event) => onSearch(event.target.value)}
          placeholder={tr("aichat.searchHistory")}
          aria-label={tr("aichat.searchHistory")}
        />
      </div>
      <div className="aichat-session-list">
        {sessions.map((task) => (
          <button
            key={task.id}
            className={`aichat-session${task.id === selectedId ? " selected" : ""}`}
            onClick={() => onSelect(task.id)}
          >
            <span className="aichat-session-top">
              <strong>{task.objective}</strong>
              <Status status={task.status} />
            </span>
            <span className="aichat-session-meta">
              <span>{shortId(task.id)}</span>
              <span>
                {tr("aichat.updatedAt", { v0: time(task.updatedAt, true) })}
              </span>
            </span>
          </button>
        ))}
        {!sessions.length && (
          <EmptyState title={tr("aichat.noSessions")}>
            {tr("aichat.noSessionsHint")}
          </EmptyState>
        )}
      </div>
    </aside>
  );
}
