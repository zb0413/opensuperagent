import { t as tr, useLocale } from "../i18n";
import type { CalendarWeekResponse } from "../api";

export function CalendarWeekGrid({
  week,
  onSelect,
}: {
  week: CalendarWeekResponse;
  onSelect: (date: string) => void;
}) {
  useLocale();
  return (
    <div className="calendar-week-grid">
      {week.days.map((day) => (
        <button
          type="button"
          className="calendar-week-cell"
          key={day.date}
          onClick={() => onSelect(day.date)}
        >
          <span className="calendar-week-date">{day.date.slice(5)}</span>
          <span
            className="calendar-chip"
            title={tr("calendar.legend")}
            aria-label={tr("calendar.chipAria", {
              v0: day.success,
              v1: day.failed,
              v2: day.planned,
            })}
          >
            {day.success}/{day.failed}/{day.planned}
          </span>
          <span className="calendar-week-caption">{tr("calendar.legend")}</span>
        </button>
      ))}
    </div>
  );
}
