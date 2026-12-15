import { t as tr, useLocale } from "../i18n";
import { useEffect, useMemo, useState } from "react";
import { api, type ScheduleRuleInput, type ScheduleView } from "../api";
import { time } from "../lib/presentation";
import { safeLogError } from "../lib/safe-log";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";

const WEEKDAYS = [
  "scheduleEditor.weekdaySun",
  "scheduleEditor.weekdayMon",
  "scheduleEditor.weekdayTue",
  "scheduleEditor.weekdayWed",
  "scheduleEditor.weekdayThu",
  "scheduleEditor.weekdayFri",
  "scheduleEditor.weekdaySat",
];

function currentZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

export function ScheduleEditorDialog({
  open,
  schedule,
  onClose,
  onSaved,
  notify,
}: {
  open: boolean;
  schedule: ScheduleView | null;
  onClose: () => void;
  onSaved: () => void;
  notify: (text: string, error?: boolean) => void;
}) {
  useLocale();
  const initialRule = schedule?.rule;
  const [name, setName] = useState(schedule?.name ?? "");
  const [prompt, setPrompt] = useState(schedule?.prompt ?? "");
  const [mode, setMode] = useState<"form" | "cron">(initialRule?.mode ?? "form");
  const [timeZone, setTimeZone] = useState(initialRule?.timeZone ?? currentZone());
  const [kind, setKind] = useState<"daily" | "weekly" | "interval">(
    initialRule?.form?.kind ?? "daily",
  );
  const [atTime, setAtTime] = useState(initialRule?.form?.atTime ?? "09:00");
  const [weekdays, setWeekdays] = useState<number[]>(
    initialRule?.form?.weekdays ?? [1],
  );
  const [everyMinutes, setEveryMinutes] = useState(
    initialRule?.form?.everyMinutes ?? 15,
  );
  const [cron, setCron] = useState(initialRule?.cron ?? "*/15 * * * *");
  const [preview, setPreview] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  const rule = useMemo<ScheduleRuleInput>(
    () =>
      mode === "cron"
        ? { mode, timeZone, cron }
        : {
            mode,
            timeZone,
            form:
              kind === "interval"
                ? { kind, everyMinutes }
                : { kind, atTime, ...(kind === "weekly" ? { weekdays } : {}) },
          },
    [mode, timeZone, cron, kind, atTime, weekdays, everyMinutes],
  );
  const ruleKey = JSON.stringify(rule);

  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => {
      setPreview([]);
      api
        .previewScheduleRule(rule)
        .then((result) => setPreview(result.times))
        .catch(() => setPreview([]));
    }, 250);
    return () => clearTimeout(timer);
  }, [open, rule, ruleKey]);

  async function save() {
    if (!name.trim() || !prompt.trim()) {
      notify(tr("scheduleEditor.required"), true);
      return;
    }
    setSaving(true);
    try {
      if (schedule) await api.updateSchedule(schedule.id, { name, prompt, rule });
      else await api.createSchedule({ name, prompt, rule });
      notify(tr(schedule ? "schedules.updated" : "schedules.created"));
      onSaved();
      onClose();
    } catch (error) {
      safeLogError(error);
      notify(String(error), true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="schedule-editor-dialog">
        <DialogHeader>
          <DialogTitle>
            {tr(
              schedule ? "scheduleEditor.editTitle" : "scheduleEditor.createTitle",
            )}
          </DialogTitle>
          <DialogDescription>{tr("scheduleEditor.hint")}</DialogDescription>
        </DialogHeader>
        <div className="schedule-editor-form">
          <label className="field">
            <span>{tr("scheduleEditor.name")}</span>
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder={tr("scheduleEditor.namePlaceholder")}
            />
          </label>
          <label className="field">
            <span>{tr("scheduleEditor.prompt")}</span>
            <textarea
              rows={3}
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
              placeholder={tr("scheduleEditor.promptPlaceholder")}
            />
          </label>
          <div className="field-row">
            <label className="field">
              <span>{tr("scheduleEditor.timeZone")}</span>
              <input
                value={timeZone}
                onChange={(event) => setTimeZone(event.target.value)}
              />
            </label>
            <div className="field">
              <span>{tr("scheduleEditor.modeLabel")}</span>
              <div className="tab-bar compact">
                <button
                  type="button"
                  className={mode === "form" ? "active" : ""}
                  onClick={() => setMode("form")}
                >
                  {tr("scheduleEditor.modeForm")}
                </button>
                <button
                  type="button"
                  className={mode === "cron" ? "active" : ""}
                  onClick={() => setMode("cron")}
                >
                  {tr("scheduleEditor.modeCron")}
                </button>
              </div>
            </div>
          </div>

          {mode === "cron" ? (
            <label className="field">
              <span>{tr("scheduleEditor.cron")}</span>
              <input
                value={cron}
                onChange={(event) => setCron(event.target.value)}
                spellCheck={false}
              />
              <small>{tr("scheduleEditor.cronHint")}</small>
            </label>
          ) : (
            <>
              <div className="field">
                <span>{tr("scheduleEditor.kind")}</span>
                <div className="tab-bar compact">
                  {(["daily", "weekly", "interval"] as const).map((value) => (
                    <button
                      type="button"
                      key={value}
                      className={kind === value ? "active" : ""}
                      onClick={() => setKind(value)}
                    >
                      {tr(`scheduleEditor.${value}`)}
                    </button>
                  ))}
                </div>
              </div>
              {kind === "interval" ? (
                <label className="field">
                  <span>{tr("scheduleEditor.everyMinutes")}</span>
                  <input
                    type="number"
                    min={1}
                    max={59}
                    value={everyMinutes}
                    onChange={(event) => setEveryMinutes(Number(event.target.value))}
                  />
                </label>
              ) : (
                <label className="field">
                  <span>{tr("scheduleEditor.atTime")}</span>
                  <input
                    type="time"
                    value={atTime}
                    onChange={(event) => setAtTime(event.target.value)}
                  />
                </label>
              )}
              {kind === "weekly" && (
                <div className="field">
                  <span>{tr("scheduleEditor.weekdays")}</span>
                  <div className="weekday-picker">
                    {WEEKDAYS.map((key, index) => (
                      <button
                        type="button"
                        key={key}
                        className={weekdays.includes(index) ? "active" : ""}
                        onClick={() =>
                          setWeekdays((current) =>
                            current.includes(index)
                              ? current.filter((day) => day !== index)
                              : [...current, index].sort((a, b) => a - b),
                          )
                        }
                      >
                        {tr(key)}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}

          <div className="field">
            <span>{tr("scheduleEditor.preview")}</span>
            <div className="preview-list">
              {preview.length ? (
                preview.map((value) => <time key={value}>{time(value, true)}</time>)
              ) : (
                <em>{tr("scheduleEditor.previewEmpty")}</em>
              )}
            </div>
          </div>
        </div>
        <div className="dialog-actions">
          <Button variant="outline" onClick={onClose}>
            {tr("scheduleEditor.cancel")}
          </Button>
          <Button onClick={() => void save()} disabled={saving}>
            {saving
              ? tr("scheduleEditor.saving")
              : tr(schedule ? "scheduleEditor.saveChanges" : "scheduleEditor.save")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
