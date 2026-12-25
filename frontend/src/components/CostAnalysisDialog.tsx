import { useEffect, useState } from "react";
import { t as tr, useLocale } from "../i18n";
import { api, type CostAnalysisRecord } from "../api";
import { CircleNotchIcon, CoinsIcon } from "@phosphor-icons/react";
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
  totalTokens: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCost: number | null;
  currency: string | null;
  unpricedTokens: number;
  estimatedRuns: number;
  missingUsageRuns: number;
  runCount: number;
  pricedRuns: number;
  toolCalls: number;
  toolErrors: number;
  peakContextRatio: number;
  peakContextTokens: number;
  topConsumers: {
    taskId: string;
    workerId: string;
    totalTokens: number;
    cost: number | null;
    share: number;
  }[];
  tasks: {
    taskId: string;
    workerId: string;
    status: string;
    totalTokens: number;
    cost: number | null;
    runCount: number;
  }[];
}

function parseStats(raw: string): ChainStatsView | null {
  try {
    return JSON.parse(raw) as ChainStatsView;
  } catch {
    return null;
  }
}

function fmtTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "0";
  const round = (value: number, digits: number) =>
    Math.round(value * 10 ** digits) / 10 ** digits;
  if (tokens >= 1_000_000) return `${round(tokens / 1_000_000, 2)}M`;
  if (tokens >= 1_000) return `${round(tokens / 1_000, 1)}k`;
  return String(Math.trunc(tokens));
}

function fmtCost(cost: number | null, currency: string | null): string {
  if (cost === null) return tr("cost.tokensOnly");
  const digits = cost > 0 && cost < 0.01 ? 6 : 4;
  return `${currency ?? "USD"} ${cost.toFixed(digits)}`;
}

export function CostAnalysisDialog({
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
  const [history, setHistory] = useState<CostAnalysisRecord[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    if (!taskId) return;
    let cancelled = false;
    setLoading(true);
    setHistory([]);
    setSelectedId(null);
    api
      .costAnalyses(taskId)
      .then((result) => {
        if (cancelled) return;
        setHistory(result.analyses);
        setSelectedId(result.analyses[0]?.id ?? null);
      })
      .catch((error) => {
        if (!cancelled) notify(error instanceof Error ? error.message : tr("cost.loadError"), true);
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
      const result = await api.costAnalysis(taskId, includeTrace);
      setHistory((prev) => [result.analysis, ...prev]);
      setSelectedId(result.analysis.id);
    } catch (error) {
      notify(error instanceof Error ? error.message : tr("cost.loadError"), true);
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
          <DialogTitle>{tr("cost.title")}</DialogTitle>
          <DialogDescription>
            {taskId ? `#${taskId.slice(-8)} · ` : ""}
            {tr("cost.hint")}
          </DialogDescription>
        </DialogHeader>
        <div className="timing-controls">
          <label className="timing-checkbox">
            <input
              type="checkbox"
              checked={includeTrace}
              onChange={(event) => setIncludeTrace(event.target.checked)}
            />
            {tr("cost.includeTrace")}
          </label>
          <Button size="sm" onClick={() => void runAnalysis()} disabled={loading}>
            {loading ? <CircleNotchIcon className="spin" /> : <CoinsIcon size={15} />}
            {loading ? tr("cost.running") : tr("cost.run")}
          </Button>
        </div>
        {history.length > 1 && (
          <div className="timing-history">
            <span>{tr("cost.history")}</span>
            <select
              value={selected?.id ?? ""}
              onChange={(event) => setSelectedId(event.target.value)}
            >
              {history.map((item) => (
                <option value={item.id} key={item.id}>
                  {item.createdAt.replace("T", " ").slice(0, 19)} ·{" "}
                  {item.scope === "trace" ? tr("cost.scopeTrace") : tr("cost.scopeTask")} · {item.model}
                </option>
              ))}
            </select>
          </div>
        )}
        {!selected ? (
          <div className="timing-empty">
            {loading ? tr("cost.running") : tr("cost.empty")}
          </div>
        ) : (
          <div className="timing-body">
            {stats && (
              <section className="timing-stats">
                <h4>{tr("cost.stats")}</h4>
                <div className="timing-metrics">
                  <span><b>{fmtTokens(stats.totalTokens)}</b> {tr("cost.metricTotal")}</span>
                  <span>{tr("cost.metricInput")} <b>{fmtTokens(stats.totalInputTokens)}</b></span>
                  <span>{tr("cost.metricOutput")} <b>{fmtTokens(stats.totalOutputTokens)}</b></span>
                  <span>{tr("cost.metricCost")} <b>{fmtCost(stats.totalCost, stats.currency)}</b></span>
                  <span><b>{stats.estimatedRuns}</b> {tr("cost.metricEstimated")} / <b>{stats.missingUsageRuns}</b> {tr("cost.metricMissing")}</span>
                  <span><b>{stats.toolCalls}</b> {tr("cost.metricTools")} / <b>{stats.toolErrors}</b> {tr("cost.metricToolErrors")}</span>
                  <span>{tr("cost.metricContext")} <b>{(stats.peakContextRatio * 100).toFixed(0)}%</b></span>
                  {stats.unpricedTokens > 0 && (
                    <span>{tr("cost.metricUnpriced")} <b>{fmtTokens(stats.unpricedTokens)}</b></span>
                  )}
                </div>
                {stats.topConsumers.length > 1 && (
                  <ul className="timing-task-list">
                    {stats.topConsumers.map((consumer) => (
                      <li key={consumer.taskId}>
                        <code>{consumer.taskId.slice(-8)}</code> {consumer.workerId} ·{" "}
                        {fmtTokens(consumer.totalTokens)} tokens ({consumer.share}%) ·{" "}
                        {fmtCost(consumer.cost, stats.currency)}
                      </li>
                    ))}
                  </ul>
                )}
                <p className="cost-note">{tr("cost.note")}</p>
              </section>
            )}
            <section className="timing-narrative">
              <h4>{tr("cost.analysis")}</h4>
              <pre className="timing-analysis-text">{selected.analysis}</pre>
            </section>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
