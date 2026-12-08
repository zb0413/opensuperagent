import { t as tr, useLocale } from "../i18n";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api, type MemoryView } from "../api";
import { time } from "../lib/presentation";
import {
  ArrowClockwiseIcon,
  BrainIcon,
  MagnifyingGlassIcon,
  PencilIcon,
  PlusIcon,
  TrashIcon,
} from "@phosphor-icons/react";
import { Button } from "../components/ui/button";
import { EmptyState, PageHeading, SectionTitle } from "../components/shared";
import { MemoryEditorDialog } from "../components/MemoryEditorDialog";

function importanceLevel(value: number): "high" | "medium" | "low" {
  if (value >= 8) return "high";
  if (value >= 4) return "medium";
  return "low";
}

export function MemoryPage({
  notify,
}: {
  notify: (text: string, error?: boolean) => void;
}) {
  useLocale();
  const [memories, setMemories] = useState<MemoryView[]>([]);
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<MemoryView | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const result = await api.memories();
      setMemories(result.memories);
      setLoadError(false);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load().catch((error) => {
      console.error(error);
      setLoadError(true);
      setLoading(false);
    });
  }, [load]);

  const visible = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return memories;
    return memories.filter((memory) =>
      `${memory.key} ${memory.title} ${memory.content} ${memory.source}`
        .toLowerCase()
        .includes(query),
    );
  }, [memories, search]);

  const average = memories.length
    ? (memories.reduce((sum, memory) => sum + memory.importance, 0) / memories.length).toFixed(1)
    : "—";
  const lastUpdated = memories
    .map((memory) => memory.updatedAt)
    .sort()
    .at(-1);

  function openCreate() {
    setEditing(null);
    setEditorOpen(true);
  }

  function openEdit(memory: MemoryView) {
    setEditing(memory);
    setEditorOpen(true);
  }

  async function remove(memory: MemoryView) {
    if (!window.confirm(tr("memories.confirmDelete"))) return;
    try {
      await api.deleteMemory(memory.id);
      notify(tr("memories.deleted"));
      await load();
    } catch (error) {
      console.error(error);
      notify(String(error), true);
    }
  }

  return (
    <>
      <PageHeading
        eyebrow="WORKSPACE MEMORY"
        title={tr("memories.title")}
        description={tr("memories.description")}
        action={
          <Button onClick={openCreate} className="primary-action">
            <PlusIcon />
            {tr("memories.new")}
          </Button>
        }
      />
      <div className="stats-strip memory-stats">
        <div className="stat">
          <div>
            <span>{tr("memories.statTotal")}</span>
            <BrainIcon size={18} />
          </div>
          <strong>{memories.length.toString().padStart(2, "0")}</strong>
          <p>{tr("memories.badge", { v0: memories.length })}</p>
        </div>
        <div className="stat">
          <div>
            <span>{tr("memories.statImportance")}</span>
            <ArrowClockwiseIcon size={18} />
          </div>
          <strong>{average}</strong>
          <p>{tr("memories.level.medium")} / 10</p>
        </div>
        <div className="stat">
          <div>
            <span>{tr("memories.statUpdated")}</span>
            <ArrowClockwiseIcon size={18} />
          </div>
          <strong className="stat-next">{lastUpdated ? time(lastUpdated, true) : "—"}</strong>
          <p>{tr("memories.sectionMeta")}</p>
        </div>
      </div>
      <section className="panel">
        <SectionTitle
          title={tr("memories.sectionTitle")}
          meta={tr("memories.sectionMeta")}
          action={
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void load().catch((error) => {
                console.error(error);
                notify(tr("memories.loadError"), true);
              })}
              disabled={loading}
            >
              <ArrowClockwiseIcon size={15} />
              {tr("memories.refresh")}
            </Button>
          }
        />
        <div className="list-toolbar">
          <div className="search-input">
            <MagnifyingGlassIcon size={17} />
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={tr("memories.searchPlaceholder")}
            />
          </div>
        </div>
        {loadError && <div className="error-inline">{tr("memories.loadError")}</div>}
        {visible.length ? (
          <div className="memory-table">
            <div className="memory-row memory-row-head">
              <span>{tr("memories.tableKey")}</span>
              <span>{tr("memories.tableTitle")}</span>
              <span>{tr("memories.tableContent")}</span>
              <span>{tr("memories.tableImportance")}</span>
              <span>{tr("memories.tableSource")}</span>
              <span>{tr("memories.tableUpdated")}</span>
              <span>{tr("memories.tableActions")}</span>
            </div>
            {visible.map((memory) => {
              const level = importanceLevel(memory.importance);
              return (
                <div className="memory-row" key={memory.id}>
                  <div className="memory-key">
                    <code>{memory.key}</code>
                    <small>{tr("memories.count", { v0: memory.useCount })}</small>
                  </div>
                  <div className="memory-title" title={memory.title}>
                    {memory.title}
                  </div>
                  <div className="memory-content" title={memory.content}>
                    {memory.content}
                  </div>
                  <div>
                    <span className={`importance-badge ${level}`}>
                      {memory.importance} · {tr(`memories.level.${level}`)}
                    </span>
                  </div>
                  <div className="memory-source">
                    {memory.source === "console"
                      ? tr("memories.sourceConsole")
                      : memory.source}
                  </div>
                  <div className="memory-updated">{time(memory.updatedAt, true)}</div>
                  <div className="memory-actions">
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={tr("memories.edit")}
                      onClick={() => openEdit(memory)}
                    >
                      <PencilIcon size={14} />
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={tr("memories.delete")}
                      onClick={() => void remove(memory)}
                    >
                      <TrashIcon size={14} />
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <EmptyState
            title={memories.length ? tr("memories.noMatch") : tr("memories.empty")}
          >
            {memories.length ? (
              tr("memories.tryOther")
            ) : (
              <Button variant="outline" onClick={openCreate}>
                {tr("memories.new")}
              </Button>
            )}
          </EmptyState>
        )}
      </section>
      {editorOpen && (
        <MemoryEditorDialog
          key={editing?.id ?? "new"}
          open
          memory={editing}
          onClose={() => setEditorOpen(false)}
          onSaved={() => void load().catch(console.error)}
          notify={notify}
        />
      )}
    </>
  );
}
