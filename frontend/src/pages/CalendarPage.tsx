import { t as tr, useLocale } from "../i18n";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  api,
  type CalendarDayResponse,
  type CalendarWeekResponse,
} from "../api";
import {
  CalendarBlankIcon,
  CaretLeftIcon,
  CaretRightIcon,
  ClockIcon,
} from "@phosphor-icons/react";
import { Button } from "../components/ui/button";
import { EmptyState, PageHeading, SectionTitle } from "../components/shared";
import { CalendarDayTimeline } from "../components/CalendarDayTimeline";
import { CalendarWeekGrid } from "../components/CalendarWeekGrid";
import { safeLogError } from "../lib/safe-log";

function todayInZone(timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function addDays(value: string, days: number): string {
  const [year, month, day] = value.split("-").map(Number);
  return new Date(Date.UTC(year!, month! - 1, day! + days))
    .toISOString()
    .slice(0, 10);
}

export function CalendarPage({
  onTask,
  onSchedules,
}: {
  onTask: (id: string) => void;
  onSchedules: () => void;
}) {
  useLocale();
  const timeZone = useMemo(
    () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
    [],
  );
  const [view, setView] = useState<"day" | "week">("day");
  const [date, setDate] = useState(() => todayInZone(
    Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
  ));
  const [day, setDay] = useState<CalendarDayResponse | null>(null);
  const [week, setWeek] = useState<CalendarWeekResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const requestSeq = useRef(0);

  const load = useCallback(async () => {
    const seq = ++requestSeq.current;
    setLoading(true);
    try {
      if (view === "day") {
        const result = await api.calendarDay(date, timeZone);
        if (seq === requestSeq.current) setDay(result);
      } else {
        const result = await api.calendarWeek(date, timeZone);
        if (seq === requestSeq.current) setWeek(result);
      }
      if (seq === requestSeq.current) setLoadError(false);
    } catch (error) {
      safeLogError(error);
      if (seq === requestSeq.current) setLoadError(true);
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [date, timeZone, view]);

  useEffect(() => {
    void Promise.resolve().then(load);
    const timer = setInterval(() => {
      void load();
    }, 10000);
    return () => clearInterval(timer);
  }, [load]);

  const summary = useMemo(() => {
    if (!day) return null;
    const success = day.occurrences.filter((item) => item.status === "success").length;
    const failed = day.occurrences.filter((item) => item.status === "failed").length;
    return `${success}/${failed}/${day.occurrences.length}`;
  }, [day]);

  return (
    <>
      <PageHeading
        eyebrow="TASK CALENDAR"
        title={tr("calendar.title")}
        description={tr("calendar.description")}
        action={
          <Button variant="outline" onClick={onSchedules}>
            <CalendarBlankIcon size={15} />
            {tr("calendar.manageSchedules")}
          </Button>
        }
      />
      <section className="panel">
        <SectionTitle
          title={date}
          meta={tr("calendar.timeZone", { v0: timeZone })}
          action={
            <div className="calendar-toolbar">
              <div className="tab-bar compact">
                <button
                  type="button"
                  className={view === "day" ? "active" : ""}
                  onClick={() => setView("day")}
                >
                  {tr("calendar.day")}
                </button>
                <button
                  type="button"
                  className={view === "week" ? "active" : ""}
                  onClick={() => setView("week")}
                >
                  {tr("calendar.week")}
                </button>
              </div>
              <Button
                variant="ghost"
                size="icon"
                aria-label={tr("calendar.previous")}
                onClick={() => setDate((value) => addDays(value, view === "day" ? -1 : -7))}
              >
                <CaretLeftIcon />
              </Button>
              <Button variant="outline" size="sm" onClick={() => setDate(todayInZone(timeZone))}>
                {tr("calendar.today")}
              </Button>
              <Button
                variant="ghost"
                size="icon"
                aria-label={tr("calendar.next")}
                onClick={() => setDate((value) => addDays(value, view === "day" ? 1 : 7))}
              >
                <CaretRightIcon />
              </Button>
            </div>
          }
        />
        {loadError && (
          <div className="error-inline" role="alert">
            {tr("calendar.error")}
          </div>
        )}
        {loading && !day && !week ? (
          <div className="page-loading compact-loading">
            <ClockIcon className="spin" size={22} />
          </div>
        ) : view === "day" ? (
          day?.occurrences.length ? (
            <>
              <div className="calendar-day-summary">
                <span className="calendar-chip large" title={tr("calendar.legend")}>
                  {summary}
                </span>
                <span>{tr("calendar.legend")}</span>
              </div>
              <CalendarDayTimeline occurrences={day.occurrences} onTask={onTask} />
            </>
          ) : (
            <EmptyState title={tr("calendar.noOccurrences")}>
              {tr("calendar.noOccurrencesHint")}
            </EmptyState>
          )
        ) : week ? (
          <>
            <CalendarWeekGrid
              week={week}
              onSelect={(value) => {
                setDate(value);
                setView("day");
              }}
            />
            <p className="calendar-week-hint">{tr("calendar.weekHint")}</p>
          </>
        ) : null}
      </section>
      <div className="calendar-legend-panel">
        <div>
          <b>{tr("calendar.legendTitle")}</b>
          <p>{tr("calendar.legendBody")}</p>
        </div>
        <Button variant="ghost" size="sm" onClick={() => void load()}>
          {tr("calendar.refresh")}
        </Button>
      </div>
    </>
  );
}
