import { t as tr, useLocale } from "../i18n";
import { ArrowUpRightIcon } from "@phosphor-icons/react";
import type { CalendarDayOccurrence } from "../api";
import { time } from "../lib/presentation";
import { Button } from "./ui/button";

export function CalendarDayTimeline({
  occurrences,
  onTask,
}: {
  occurrences: CalendarDayOccurrence[];
  onTask: (id: string) => void;
}) {
  useLocale();
  if (!occurrences.length) return null;
  return (
    <div className="calendar-timeline">
      {occurrences.map((occurrence) => (
        <div
          className="calendar-item"
          key={`${occurrence.scheduleId}-${occurrence.scheduledAt}`}
        >
          <div className="calendar-time">
            <b>{time(occurrence.scheduledAt)}</b>
            <span>{occurrence.scheduledAt.slice(0, 10)}</span>
          </div>
          <div className="calendar-marker">
            <i className={`state-dot ${occurrence.status}`} />
          </div>
          <div className="calendar-copy">
            <div className="calendar-item-head">
              <b>{occurrence.scheduleName}</b>
              <span className={`status-pill ${occurrence.status}`}>
                {tr(`calendar.status.${occurrence.status}`)}
              </span>
            </div>
            {occurrence.error && <p className="calendar-error">{occurrence.error}</p>}
          </div>
          <div className="calendar-item-action">
            {occurrence.taskId ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => onTask(occurrence.taskId!)}
              >
                {tr("calendar.openTask")}
                <ArrowUpRightIcon size={13} />
              </Button>
            ) : (
              <span className="subtle-tag">{tr("calendar.noTask")}</span>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
