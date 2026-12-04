import { t as tr, useLocale } from "../i18n";
import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeftIcon,
  CircleNotchIcon,
  GitBranchIcon,
  MagnifyingGlassIcon,
  StackIcon,
} from "@phosphor-icons/react";
import { api, type TaskGraphData } from "../api";
import { Button } from "../components/ui/button";
import { EmptyState, PageHeading } from "../components/shared";
import { TaskGraph } from "../components/TaskGraph";
import { shortId } from "../lib/presentation";

export function TaskGraphPage({
  taskId,
  onTask,
  onNavigate,
  notify,
}: {
  taskId: string | null;
  onTask: (id: string) => void;
  onNavigate: (page: string) => void;
  notify: (text: string, error?: boolean) => void;
}) {
  useLocale();
  const [graph, setGraph] = useState<TaskGraphData | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState("");
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    const request = taskId ? api.taskGraphFor(taskId) : api.taskGraph();
    request
      .then((result) => {
        if (!cancelled) {
          setGraph(result);
          setFailed(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setFailed(true);
          notify(tr("graph.loadError"), true);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [taskId, reload, notify]);

  const options = useMemo(() => {
    const term = query.trim().toLowerCase();
    return (graph?.nodes ?? [])
      .filter(
        (node) =>
          !term ||
          node.id.toLowerCase().includes(term) ||
          node.task.objective.toLowerCase().includes(term),
      )
      .slice(0, 30);
  }, [graph, query]);
  const focus = graph?.nodes.find((node) => node.id === graph.focusId) ?? null;
  const openFocus = (id: string) => {
    setQuery("");
    onNavigate(`taskGraph/${id}`);
  };

  return (
    <>
      <PageHeading
        eyebrow="TASK RELATIONS"
        title={tr("graph.title")}
        description={tr("graph.description")}
        action={
          <Button variant="outline" onClick={() => onNavigate("tasks")}>
            <ArrowLeftIcon size={15} />
            {tr("graph.backToTasks")}{" "}
          </Button>
        }
      />
      <section className="panel graph-panel">
        <div className="graph-toolbar">
          <div className="graph-view-switch">
            <button
              type="button"
              className={!taskId ? "active" : ""}
              onClick={() => onNavigate("taskGraph")}
            >
              <StackIcon size={15} />
              {tr("graph.allView")}{" "}
            </button>
            <button
              type="button"
              className={taskId ? "active" : ""}
              onClick={() => {
                const target = taskId ?? graph?.nodes[0]?.id;
                if (target) openFocus(target);
              }}
            >
              <GitBranchIcon size={15} />
              {tr("graph.focusView")}{" "}
            </button>
          </div>
          <div className="graph-search search-input">
            <MagnifyingGlassIcon size={16} />
            <input
              list="task-graph-options"
              value={query}
              placeholder={tr("graph.searchTask")}
              aria-label={tr("graph.searchTask")}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && options[0]) openFocus(options[0].id);
              }}
            />
            <datalist id="task-graph-options">
              {options.map((node) => (
                <option
                  key={node.id}
                  value={node.id}
                  label={`#${shortId(node.id)} · ${node.task.objective}`}
                />
              ))}
            </datalist>
          </div>
          <span className="graph-count">
            {graph?.nodes.length ?? 0} {tr("common.count.tasks")}{" "}
          </span>
        </div>
        {focus && (
          <div className="graph-focus-banner">
            <GitBranchIcon size={17} />
            <span>
              <b>{tr("graph.focusLabel")}</b>
              {focus.task.objective}
            </span>
            <code>#{shortId(focus.id)}</code>
            <Button variant="ghost" size="sm" onClick={() => onTask(focus.id)}>
              {tr("common.view", { v0: shortId(focus.id) })}{" "}
              <ArrowLeftIcon size={13} className="flip-horizontal" />
            </Button>
          </div>
        )}
        {loading && !graph ? (
          <div className="graph-state">
            <CircleNotchIcon className="spin" size={20} />
            {tr("graph.loading")}{" "}
          </div>
        ) : failed ? (
          <EmptyState title={tr("graph.loadError")}>
            <Button
              variant="outline"
              onClick={() => setReload((value) => value + 1)}
            >
              {tr("shell.retry")}{" "}
            </Button>
          </EmptyState>
        ) : !graph || !graph.nodes.length ? (
          <EmptyState title={tr("graph.empty")}>{tr("graph.emptyHint")} </EmptyState>
        ) : (
          <TaskGraph data={graph} onTask={onTask} onFocus={openFocus} />
        )}
      </section>
    </>
  );
}
