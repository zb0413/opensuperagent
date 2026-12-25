import { t as tr, useLocale } from "../i18n";
import type { Task } from "../api";
import {
  PlusIcon,
  RobotIcon,
  ArrowUpRightIcon,
  ChartLineIcon,
  CoinsIcon,
} from "@phosphor-icons/react";
import { Button } from "./ui/button";
import { EmptyState, SourceIcon, Status } from "./shared";
import {
  sourceName,
  shortId,
  time,
  taskFailureReason,
} from "../lib/presentation";
function FailureReason({ reason }: { reason: string }) {
  if (!reason) return null;
  return (
    <small className="task-failure" title={reason}>
      <span className="task-failure-label">
        {tr("common.failureReason")}:{" "}
      </span>
      {reason}
    </small>
  );
}
export function TaskList({
  tasks,
  onTask,
  onAnalyze,
  onCostAnalyze,
  compact = false,
  onCreate,
}: {
  tasks: Task[];
  onTask: (id: string) => void;
  onAnalyze?: (id: string) => void;
  onCostAnalyze?: (id: string) => void;
  compact?: boolean;
  onCreate: () => void;
}) {
  useLocale();
  if (!tasks.length)
    return (
      <EmptyState title={tr("tasks.readyTitle")}>
        {tr("tasks.readyHint")}{" "}
        <br />
        <Button variant="outline" className="empty-action" onClick={onCreate}>
          <PlusIcon />
          {tr("common.firstGoal")}{" "}
        </Button>
      </EmptyState>
    );
  return (
    <div className={`task-list ${compact ? "task-list-compact" : ""} ${onAnalyze || onCostAnalyze ? "with-analysis" : ""}`}>
      <div className="task-list-head">
        <span>{tr("tasks.colGoal")}</span>
        <span>Worker</span>
        <span>{tr("tasks.colStatus")}</span>
        <span>{tr("tasks.colUpdated")}</span>
        <span />
      </div>
      {tasks.map((task) => (
        <div
          className="task-row"
          role="button"
          tabIndex={0}
          key={task.id}
          onClick={() => onTask(task.id)}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              onTask(task.id);
            }
          }}
        >
          <div className="task-objective">
            <span className="task-source">
              <SourceIcon source={task.source} size={17} />
            </span>
            <div>
              <strong>{task.objective}</strong>
              <small>
                #{shortId(task.id)}
                <span>·</span>
                {task.runCount}
                {" "}{tr("common.count.runs")}
                <span>·</span>
                {sourceName(task.source) ?? task.source}
              </small>
              <FailureReason reason={taskFailureReason(task)} />
            </div>
          </div>
          <span className="worker-label">
            <RobotIcon size={14} />
            {task.definition.id}
          </span>
          <Status status={task.status} />
          <time>{time(task.updatedAt)}</time>
          <div className="task-row-actions">
            {onAnalyze && (
              <button
                type="button"
                className="task-analyze-button"
                title={tr("tasks.analyzeButton")}
                aria-label={tr("tasks.analyzeButton")}
                onClick={(event) => {
                  event.stopPropagation();
                  onAnalyze(task.id);
                }}
                onKeyDown={(event) => event.stopPropagation()}
              >
                <ChartLineIcon size={14} />
              </button>
            )}
            {onCostAnalyze && (
              <button
                type="button"
                className="task-analyze-button"
                title={tr("tasks.costAnalyzeButton")}
                aria-label={tr("tasks.costAnalyzeButton")}
                onClick={(event) => {
                  event.stopPropagation();
                  onCostAnalyze(task.id);
                }}
                onKeyDown={(event) => event.stopPropagation()}
              >
                <CoinsIcon size={14} />
              </button>
            )}
            <ArrowUpRightIcon size={16} className="row-arrow" />
          </div>
        </div>
      ))}
    </div>
  );
}
