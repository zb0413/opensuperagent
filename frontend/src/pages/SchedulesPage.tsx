import { t as tr, useLocale } from "../i18n";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  api,
  type CalendarDayResponse,
  type ScheduleRuleInput,
  type ScheduleView,
} from "../api";
import { time } from "../lib/presentation";
import { safeLogError } from "../lib/safe-log";
import {
  ArrowClockwiseIcon,
  CalendarBlankIcon,
  CheckCircleIcon,
  ClockIcon,
  MagnifyingGlassIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  TrashIcon,
} from "@phosphor-icons/react";
import { Button } from "../components/ui/button";
import { EmptyState, PageHeading, SectionTitle } from "../components/shared";
import { ScheduleEditorDialog } from "../components/ScheduleEditorDialog";

function zoneNow(): string {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function ruleSummary(rule: ScheduleRuleInput): string {
  if (rule.mode === "cron")
    return tr("schedules.summary.cron", { v0: rule.cron ?? "—" });
  const form = rule.form;
  if (!form) return "—";
  if (form.kind === "interval")
    return tr("schedules.summary.interval", { v0: form.everyMinutes ?? "—" });
  const label =
    form.kind === "daily"
      ? tr("schedules.summary.daily", { v0: form.atTime ?? "—" })
      : tr("schedules.summary.weekly", { v0: form.atTime ?? "—" });
  return `${label} · ${tr("schedules.summary.timezone", { v0: rule.timeZone })}`;
}

export function SchedulesPage({
  notify,
  onCalendar,
}: {
  notify: (text: string, error?: boolean) => void;
  onCalendar: () => void;
}) {
  useLocale();
  const timeZone = useMemo(
    () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
    [],
  );
  const [schedules, setSchedules] = useState<ScheduleView[]>([]);
  const [day, setDay] = useState<CalendarDayResponse | null>(null);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("all");
  const [ruleType, setRuleType] = useState("all");
  const [editing, setEditing] = useState<ScheduleView | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [loadError, setLoadError] = useState(false);

  const load = useCallback(async () => {
    const date = zoneNow();
    const [list, today] = await Promise.all([
      api.schedules(),
      api.calendarDay(date, timeZone),
    ]);
    setSchedules(list.schedules);
    setDay(today);
    setLoadError(false);
  }, [timeZone]);

  useEffect(() => {
    void Promise.resolve().then(load).catch((error) => {
      safeLogError(error);
      setLoadError(true);
    });
    const timer = setInterval(() => {
      void load().catch(safeLogError);
    }, 10000);
    return () => clearInterval(timer);
  }, [load]);

  const visible = schedules.filter((schedule) => {
    if (status === "enabled" && !schedule.enabled) return false;
    if (status === "disabled" && schedule.enabled) return false;
    if (ruleType !== "all" && schedule.rule.mode !== ruleType) return false;
    return `${schedule.name} ${schedule.prompt}`
      .toLowerCase()
      .includes(search.toLowerCase());
  });
  const enabled = schedules.filter((schedule) => schedule.enabled).length;
  const nextRun = schedules
    .map((schedule) => schedule.nextRunAt)
    .filter((value): value is string => !!value)
    .sort()[0];

  function openCreate() {
    setEditing(null);
    setEditorOpen(true);
  }

  function openEdit(schedule: ScheduleView) {
    setEditing(schedule);
    setEditorOpen(true);
  }

  async function toggle(schedule: ScheduleView) {
    try {
      await api.setScheduleEnabled(schedule.id, !schedule.enabled);
      await load();
    } catch (error) {
      safeLogError(error);
      notify(String(error), true);
    }
  }

  async function runNow(schedule: ScheduleView) {
    try {
      await api.runSchedule(schedule.id);
      notify(tr("schedules.started"));
      await load();
    } catch (error) {
      safeLogError(error);
      notify(String(error), true);
    }
  }

  async function remove(schedule: ScheduleView) {
    if (!window.confirm(tr("schedules.confirmDelete"))) return;
    try {
      await api.deleteSchedule(schedule.id);
      notify(tr("schedules.deleted"));
      await load();
    } catch (error) {
      safeLogError(error);
      notify(String(error), true);
    }
  }

  return (
    <>
      <PageHeading
        eyebrow="SCHEDULED TASKS"
        title={tr("schedules.title")}
        description={tr("schedules.description")}
        action={
          <Button onClick={openCreate} className="primary-action">
            <PlusIcon />
            {tr("schedules.new")}
          </Button>
        }
      />
      <div className="stats-strip">
        <div className="stat">
          <div>
            <span>{tr("schedules.statEnabled")}</span>
            <ClockIcon size={18} />
          </div>
          <strong>{enabled.toString().padStart(2, "0")}</strong>
          <p>{tr("schedules.enabledBadge", { v0: schedules.length })}</p>
        </div>
        <div className="stat">
          <div>
            <span>{tr("schedules.statToday")}</span>
            <CalendarBlankIcon size={18} />
          </div>
          <strong>{(day?.occurrences.length ?? 0).toString().padStart(2, "0")}</strong>
          <p>{day?.date ?? ""}</p>
        </div>
        <div className="stat">
          <div>
            <span>{tr("schedules.statSuccess")}</span>
            <CheckCircleIcon size={18} />
          </div>
          <strong className="stat-success">
            {(day?.occurrences.filter((item) => item.status === "success").length ?? 0)
              .toString()
              .padStart(2, "0")}
          </strong>
          <p>{tr("calendar.legend")}</p>
        </div>
        <div className="stat">
          <div>
            <span>{tr("schedules.statNext")}</span>
            <ArrowClockwiseIcon size={18} />
          </div>
          <strong className="stat-next">{nextRun ? time(nextRun, true) : "—"}</strong>
          <p>{timeZone}</p>
        </div>
      </div>
      <section className="panel">
        <SectionTitle
          title={tr("schedules.sectionTitle")}
          meta={tr("schedules.sectionMeta")}
          action={
            <Button variant="ghost" size="sm" onClick={onCalendar}>
              <CalendarBlankIcon size={15} />
              {tr("schedules.openCalendar")}
            </Button>
          }
        />
        <div className="list-toolbar">
          <div className="search-input">
            <MagnifyingGlassIcon size={17} />
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={tr("schedules.searchPlaceholder")}
            />
          </div>
          <div className="toolbar-filters">
            <select
              value={status}
              onChange={(event) => setStatus(event.target.value)}
              aria-label={tr("schedules.filterStatusAria")}
            >
              <option value="all">{tr("schedules.filterAll")}</option>
              <option value="enabled">{tr("schedules.filterEnabled")}</option>
              <option value="disabled">{tr("schedules.filterDisabled")}</option>
            </select>
            <select
              value={ruleType}
              onChange={(event) => setRuleType(event.target.value)}
              aria-label={tr("schedules.filterRuleAria")}
            >
              <option value="all">{tr("schedules.allRules")}</option>
              <option value="form">{tr("schedules.formRule")}</option>
              <option value="cron">{tr("schedules.cronRule")}</option>
            </select>
          </div>
        </div>
        {loadError && <div className="error-inline">{tr("schedules.loadError")}</div>}
        {visible.length ? (
          <div className="schedule-table">
            <div className="schedule-row schedule-row-head">
              <span>{tr("schedules.tableName")}</span>
              <span>{tr("schedules.tableRule")}</span>
              <span>{tr("schedules.tableNext")}</span>
              <span>{tr("schedules.tableStatus")}</span>
              <span>{tr("schedules.tableActions")}</span>
            </div>
            {visible.map((schedule) => (
              <div className="schedule-row" key={schedule.id}>
                <div className="schedule-name">
                  <b>{schedule.name}</b>
                  <p title={schedule.prompt}>{schedule.prompt}</p>
                </div>
                <div className="schedule-rule">
                  <span className="subtle-tag">{ruleSummary(schedule.rule)}</span>
                </div>
                <div className="schedule-next">
                  {schedule.nextRunAt ? time(schedule.nextRunAt, true) : "—"}
                </div>
                <div>
                  <button
                    type="button"
                    className={`toggle-switch ${schedule.enabled ? "on" : ""}`}
                    role="switch"
                    aria-checked={schedule.enabled}
                    aria-label={tr("schedules.toggleAria", { v0: schedule.name })}
                    onClick={() => void toggle(schedule)}
                  >
                    <i />
                  </button>
                </div>
                <div className="schedule-actions">
                  <Button variant="ghost" size="sm" onClick={() => openEdit(schedule)}>
                    <PencilIcon size={14} />
                    {tr("schedules.edit")}
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => void runNow(schedule)}>
                    <PlayIcon size={14} />
                    {tr("schedules.runNow")}
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => void remove(schedule)}>
                    <TrashIcon size={14} />
                    {tr("schedules.delete")}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <EmptyState
            title={schedules.length ? tr("schedules.noMatch") : tr("schedules.empty")}
          >
            {schedules.length ? (
              tr("schedules.tryOther")
            ) : (
              <Button variant="outline" onClick={openCreate}>
                {tr("schedules.new")}
              </Button>
            )}
          </EmptyState>
        )}
      </section>
      {editorOpen && (
        <ScheduleEditorDialog
          key={editing?.id ?? "new"}
          open
          schedule={editing}
          onClose={() => setEditorOpen(false)}
          onSaved={() => void load()}
          notify={notify}
        />
      )}
    </>
  );
}
