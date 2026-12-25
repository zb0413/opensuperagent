import { t as tr, useLocale } from "../i18n";
import { useEffect, useState } from "react";
import type { Overview, Task, TaskPage } from "../api";
import { api } from "../api";
import {
  PlusIcon,
  MagnifyingGlassIcon,
  FunnelIcon,
  ArrowUpRightIcon,
  GitBranchIcon,
  CaretLeftIcon,
  CaretRightIcon,
  CircleNotchIcon,
} from "@phosphor-icons/react";
import { Button } from "../components/ui/button";
import { TaskList } from "../components/TaskList";
import { TimingAnalysisDialog } from "../components/TimingAnalysisDialog";
import { CostAnalysisDialog } from "../components/CostAnalysisDialog";
import { EmptyState, PageHeading } from "../components/shared";
import { sourceName } from "../lib/presentation";
import { WaitingTasksPage } from "./WaitingTasksPage";

const PAGE_SIZE = 10;
const PAGE_SIZES = [10, 20, 50, 100];

export function TasksPage({
  data,
  refresh,
  notify,
  onTask,
  onCreate,
  onGraph,
}: {
  data: Overview;
  refresh: () => Promise<void>;
  notify: (text: string, error?: boolean) => void;
  onTask: (id: string) => void;
  onCreate: () => void;
  onGraph: () => void;
}) {
  useLocale();
  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const [source, setSource] = useState("");
  const [worker, setWorker] = useState("");
  const [offset, setOffset] = useState(0);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [page, setPage] = useState<TaskPage | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const [analysisTaskId, setAnalysisTaskId] = useState<string | null>(null);
  const [costTaskId, setCostTaskId] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => setTerm(search), 280);
    return () => window.clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api
      .taskList({ q: term, status: filter, source, worker, offset, limit })
      .then((result) => {
        if (!cancelled) {
          setPage(result);
          setFailed(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setFailed(true);
          notify(tr("tasks.loadError"), true);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    term,
    filter,
    source,
    worker,
    offset,
    limit,
    reload,
    data.generatedAt,
    notify,
  ]);

  const tabs = [
    { id: "all", label: tr("common.allTasks") },
    { id: "open", label: tr("common.inProgress") },
    { id: "waiting", label: tr("waiting.listTitle") },
    { id: "completed", label: tr("status.completed") },
    { id: "failed", label: tr("tasks.tabFailed") },
  ];
  const counts = page?.counts ?? {};
  const tasks: Task[] = page?.tasks ?? [];
  const total = page?.total ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / limit));
  const currentPage = Math.floor(offset / limit) + 1;
  const reset = (next: string) => {
    setOffset(0);
    return next;
  };

  return (
    <>
      <PageHeading
        eyebrow="TASK RUNS"
        title={tr("tasks.title")}
        description={tr("tasks.description")}
        action={
          <Button onClick={onCreate}>
            <PlusIcon />
            {tr("common.newGoal")}{" "}
          </Button>
        }
      />
      <section className="panel">
        <div className="tab-bar task-tabs">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              className={filter === tab.id ? "active" : ""}
              onClick={() => {
                setFilter(tab.id);
                setOffset(0);
              }}
            >
              {tab.label}
              <span>{counts[tab.id] ?? 0}</span>
            </button>
          ))}
        </div>
        {filter === "waiting" ? (
          <div className="waiting-tab">
            <WaitingTasksPage
              data={data}
              refresh={refresh}
              notify={notify}
              onTask={onTask}
              embedded
            />
          </div>
        ) : (
          <>
            <div className="list-toolbar">
              <div className="search-input">
                <MagnifyingGlassIcon size={17} />
                <input
                  placeholder={tr("tasks.searchPlaceholder")}
                  aria-label={tr("shared.searchTasksAria")}
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setOffset(0);
                  }}
                />
              </div>
              <div className="toolbar-filters">
                <FunnelIcon size={15} />
                <select
                  aria-label={tr("tasks.filterSource")}
                  value={source}
                  onChange={(e) => setSource(reset(e.target.value))}
                >
                  <option value="">{tr("common.allSources")}</option>
                  {data.sources.map((s) => (
                    <option key={s.id} value={s.id}>
                      {sourceName(s.id) ?? s.id}
                    </option>
                  ))}
                </select>
                <select
                  aria-label={tr("tasks.filterWorker")}
                  value={worker}
                  onChange={(e) => setWorker(reset(e.target.value))}
                >
                  <option value="">{tr("tasks.filterAllWorkers")}</option>
                  {data.definitions.map((definition) => (
                    <option value={definition.id} key={definition.id}>
                      {definition.id}
                    </option>
                  ))}
                </select>
                <Button
                  variant="outline"
                  size="sm"
                  className="graph-toolbar-button"
                  onClick={onGraph}
                >
                  <GitBranchIcon size={15} />
                  {tr("tasks.graphButton")}{" "}
                </Button>
              </div>
            </div>
            {loading && !page ? (
              <div className="list-loading">
                <CircleNotchIcon className="spin" size={18} />
                {tr("tasks.loading")}{" "}
              </div>
            ) : failed ? (
              <EmptyState title={tr("tasks.loadError")}>
                <Button
                  variant="outline"
                  onClick={() => {
                    void refresh();
                    setReload((value) => value + 1);
                  }}
                >
                  {tr("shell.retry")}{" "}
                </Button>
              </EmptyState>
            ) : tasks.length ? (
              <TaskList
                tasks={tasks}
                onTask={onTask}
                onAnalyze={setAnalysisTaskId}
                onCostAnalyze={setCostTaskId}
                onCreate={onCreate}
              />
            ) : (
              <EmptyState
                title={data.tasks.length ? tr("tasks.noMatch") : tr("tasks.empty")}
              >
                {data.tasks.length ? (
                  tr("tasks.tryOther")
                ) : (
                  <Button variant="outline" onClick={onCreate}>
                    {tr("common.firstGoal")}{" "}
                  </Button>
                )}
              </EmptyState>
            )}
            <div className="list-footer">
              {tr("tasks.showing")} {tasks.length} / {total}{" "}
              {tr("common.count.tasks")}{" "}
              <div className="pagination">
                <button
                  type="button"
                  aria-label={tr("pagination.prev")}
                  disabled={offset === 0}
                  onClick={() => setOffset(Math.max(0, offset - limit))}
                >
                  <CaretLeftIcon size={14} />
                </button>
                <span>
                  {tr("pagination.page", {
                    v0: currentPage,
                    v1: pageCount,
                  })}
                </span>
                <button
                  type="button"
                  aria-label={tr("pagination.next")}
                  disabled={currentPage >= pageCount}
                  onClick={() =>
                    setOffset(Math.min((pageCount - 1) * limit, offset + limit))
                  }
                >
                  <CaretRightIcon size={14} />
                </button>
                <select
                  aria-label={tr("pagination.pageSize")}
                  value={limit}
                  onChange={(e) => {
                    setLimit(Number(e.target.value));
                    setOffset(0);
                  }}
                >
                  {PAGE_SIZES.map((size) => (
                    <option key={size} value={size}>
                      {size} / {tr("common.count.tasks")}
                    </option>
                  ))}
                </select>
              </div>
              <span>
                {tr("tasks.footerHint")}{" "}
                <ArrowUpRightIcon size={13} />
              </span>
            </div>
          </>
        )}
      </section>
      <TimingAnalysisDialog
        taskId={analysisTaskId}
        onClose={() => setAnalysisTaskId(null)}
        notify={notify}
      />
      <CostAnalysisDialog
        taskId={costTaskId}
        onClose={() => setCostTaskId(null)}
        notify={notify}
      />
    </>
  );
}
