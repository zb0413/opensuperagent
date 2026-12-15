import { t as tr, useLocale } from "../i18n";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  api,
  type MemoryView,
  type MemoryWorkspaceView,
} from "../api";
import { time } from "../lib/presentation";
import { safeLogError } from "../lib/safe-log";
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
import { MemoryWorkspaceSidebar } from "../components/MemoryWorkspaceSidebar";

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
  const [workspaces, setWorkspaces] = useState<MemoryWorkspaceView[]>([]);
  const [selectedWorkspaceKey, setSelectedWorkspaceKey] = useState<string | null>(null);
  const [memories, setMemories] = useState<MemoryView[]>([]);
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<MemoryView | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async (workspaceKey: string | null) => {
    setLoading(true);
    try {
      let result = await api.memories(workspaceKey ?? undefined);
      const active =
        workspaceKey &&
        result.workspaces.some((item) => item.workspaceKey === workspaceKey)
          ? workspaceKey
          : (result.workspaces[0]?.workspaceKey ?? null);
      if (active !== workspaceKey) {
        result = await api.memories(active ?? undefined);
      }
      setWorkspaces(result.workspaces);
      setSelectedWorkspaceKey(active);
      setMemories(result.memories);
      setLoadError(false);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    queueMicrotask(() => {
      void load(selectedWorkspaceKey).catch((error) => {
        safeLogError(error);
        setLoadError(true);
        setLoading(false);
      });
    });
  }, [load, selectedWorkspaceKey]);

  function selectWorkspace(workspaceKey: string) {
    setSearch("");
    setSelectedWorkspaceKey(workspaceKey);
  }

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
    if (!selectedWorkspaceKey) return;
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
      await api.deleteMemory(memory.id, selectedWorkspaceKey ?? undefined);
      notify(tr("memories.deleted"));
      await load(selectedWorkspaceKey);
    } catch (error) {
      safeLogError(error);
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
          <Button
            onClick={openCreate}
            className="primary-action"
            disabled={!selectedWorkspaceKey}
            title={selectedWorkspaceKey ? undefined : tr("memories.newDisabled")}
          >
            <PlusIcon />
            {tr("memories.new")}
          </Button>
        }
      />
      <div className="memory-layout">
        <MemoryWorkspaceSidebar
          workspaces={workspaces}
          selectedWorkspaceKey={selectedWorkspaceKey}
          onSelect={selectWorkspace}
          loading={loading}
        />
        <div className="memory-detail">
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
              onClick={() => void load(selectedWorkspaceKey).catch((error) => {
                safeLogError(error);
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
              const kind = memory.kind ?? "fact";
              return (
                <div className="memory-row" key={memory.id}>
                  <div className="memory-key">
                    <code>{memory.key}</code>
                    <span className={`memory-kind-badge ${kind}`}>
                      {tr(`memories.kind.${kind}`)}
                    </span>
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
              <>
                <Button
                  variant="outline"
                  onClick={openCreate}
                  disabled={!selectedWorkspaceKey}
                  title={selectedWorkspaceKey ? undefined : tr("memories.newDisabled")}
                >
                  {tr("memories.new")}
                </Button>
                {!selectedWorkspaceKey && (
                  <span className="memory-empty-hint">{tr("memories.newDisabled")}</span>
                )}
              </>
            )}
          </EmptyState>
        )}
          </section>
        </div>
      </div>
      {editorOpen && (
        <MemoryEditorDialog
          key={editing?.id ?? "new"}
          open
          memory={editing}
          workspaceKey={selectedWorkspaceKey}
          onClose={() => setEditorOpen(false)}
          onSaved={() => void load(selectedWorkspaceKey).catch(safeLogError)}
          notify={notify}
        />
      )}
    </>
  );
}
