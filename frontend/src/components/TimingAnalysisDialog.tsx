import { useEffect, useState } from "react";
import { t as tr, useLocale } from "../i18n";
import { api, type TimingAnalysisRecord } from "../api";
import { CircleNotchIcon, ChartLineIcon } from "@phosphor-icons/react";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";

interface ChainStatsView {
  scope: "task" | "trace";
  totalSeconds: number;
  sumTaskSeconds: number;
  modelWaitSeconds: number;
  humanWaitSeconds: number;
  nonRunSeconds: number;
  toolCalls: number;
  toolErrors: number;
  taskCount: number;
  tasks: {
    taskId: string;
    workerId: string;
    status: string;
    totalSeconds: number;
    modelWaitSeconds: number;
    humanWaitSeconds: number;
    runSeconds: number;
    toolCalls: number;
    toolErrors: number;
  }[];
}

function parseStats(raw: string): ChainStatsView | null {
  try {
    return JSON.parse(raw) as ChainStatsView;
  } catch {
    return null;
  }
}

function fmt(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0s";
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h) return `${h}h${String(m).padStart(2, "0")}m${String(s).padStart(2, "0")}s`;
  if (m) return `${m}m${String(s).padStart(2, "0")}s`;
  return `${s}s`;
}

export function TimingAnalysisDialog({
  taskId,
  onClose,
  notify,
}: {
  taskId: string | null;
  onClose: () => void;
  notify: (text: string, error?: boolean) => void;
}) {
  useLocale();
  const [includeTrace, setIncludeTrace] = useState(false);
  const [loading, setLoading] = useState(false);
  const [history, setHistory] = useState<TimingAnalysisRecord[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    if (!taskId) return;
    let cancelled = false;
    setLoading(true);
    setHistory([]);
    setSelectedId(null);
    api
      .timingAnalyses(taskId)
      .then((result) => {
        if (cancelled) return;
        setHistory(result.analyses);
        setSelectedId(result.analyses[0]?.id ?? null);
      })
      .catch((error) => {
        if (!cancelled) notify(error instanceof Error ? error.message : tr("timing.loadError"), true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [taskId, notify]);

  const runAnalysis = async () => {
    if (!taskId) return;
    setLoading(true);
    try {
      const result = await api.timingAnalysis(taskId, includeTrace);
      setHistory((prev) => [result.analysis, ...prev]);
      setSelectedId(result.analysis.id);
    } catch (error) {
      notify(error instanceof Error ? error.message : tr("timing.loadError"), true);
    } finally {
      setLoading(false);
    }
  };

  const selected = history.find((item) => item.id === selectedId) ?? history[0] ?? null;
  const stats = selected ? parseStats(selected.stats) : null;

  return (
    <Dialog open={!!taskId} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="timing-dialog-content">
        <DialogHeader>
          <DialogTitle>{tr("timing.title")}</DialogTitle>
          <DialogDescription>
            {taskId ? `#${taskId.slice(-8)} · ` : ""}
            {tr("timing.hint")}
          </DialogDescription>
        </DialogHeader>
        <div className="timing-controls">
          <label className="timing-checkbox">
            <input
              type="checkbox"
              checked={includeTrace}
              onChange={(event) => setIncludeTrace(event.target.checked)}
            />
            {tr("timing.includeTrace")}
          </label>
          <Button size="sm" onClick={() => void runAnalysis()} disabled={loading}>
            {loading ? <CircleNotchIcon className="spin" /> : <ChartLineIcon size={15} />}
            {loading ? tr("timing.running") : tr("timing.run")}
          </Button>
        </div>
        {history.length > 1 && (
          <div className="timing-history">
            <span>{tr("timing.history")}</span>
            <select
              value={selected?.id ?? ""}
              onChange={(event) => setSelectedId(event.target.value)}
            >
              {history.map((item) => (
                <option value={item.id} key={item.id}>
                  {item.createdAt.replace("T", " ").slice(0, 19)} ·{" "}
                  {item.scope === "trace" ? tr("timing.scopeTrace") : tr("timing.scopeTask")} · {item.model}
                </option>
              ))}
            </select>
          </div>
        )}
        {!selected ? (
          <div className="timing-empty">
            {loading ? tr("timing.running") : tr("timing.empty")}
          </div>
        ) : (
          <div className="timing-body">
            {stats && (
              <section className="timing-stats">
                <h4>{tr("timing.stats")}</h4>
                <div className="timing-metrics">
                  <span><b>{fmt(stats.totalSeconds)}</b> total</span>
                  <span><b>{fmt(stats.modelWaitSeconds)}</b> model wait</span>
                  <span><b>{fmt(stats.humanWaitSeconds)}</b> human wait</span>
                  <span><b>{fmt(stats.nonRunSeconds)}</b> non-run gap</span>
                  <span><b>{stats.toolCalls}</b> tools / <b>{stats.toolErrors}</b> errors</span>
                </div>
                {stats.tasks.length > 1 && (
                  <ul className="timing-task-list">
                    {stats.tasks.map((t) => (
                      <li key={t.taskId}>
                        <code>{t.taskId.slice(-8)}</code> {t.workerId} ({t.status}) ·{" "}
                        {fmt(t.totalSeconds)} total · {fmt(t.modelWaitSeconds)} model
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}
            <section className="timing-narrative">
              <h4>{tr("timing.analysis")}</h4>
              <pre className="timing-analysis-text">{selected.analysis}</pre>
            </section>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
