import { t as tr, useLocale } from "../i18n";
import { useEffect, useRef, useState } from "react";
import {
  ArrowClockwiseIcon,
  CpuIcon,
  HeartbeatIcon,
  LockIcon,
} from "@phosphor-icons/react";
import {
  api,
  type ModelSelection,
  type ProviderConfig,
  type RuntimeSettings,
  type SelfCheckReport,
  type SelfCheckStatus,
} from "../api";
import { Button } from "./ui/button";

type Props = {
  settings: RuntimeSettings;
};

function statusClass(status: SelfCheckStatus): string {
  if (status === "ok") return "success";
  if (status === "error") return "failed";
  if (status === "warning") return "warning";
  return "";
}

export function SelfCheckPanel({ settings }: Props) {
  useLocale();
  const [report, setReport] = useState<SelfCheckReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const controller = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      controller.current?.abort();
      controller.current = null;
    },
    [],
  );

  async function run() {
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    setBusy(true);
    setError("");
    setReport(null);
    try {
      const result = await api.selfCheck(abort.signal);
      if (!abort.signal.aborted) setReport(result);
    } catch (e) {
      if (abort.signal.aborted) return;
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (!abort.signal.aborted) {
        setBusy(false);
        if (controller.current === abort) controller.current = null;
      }
    }
  }

  return (
    <div className="self-check-panel">
      <section className="panel settings-panel self-check-overview">
        <div className="self-check-head">
          <div>
            <h2>
              <HeartbeatIcon />
              {tr("selfCheck.title")}{" "}
            </h2>
            <p className="muted">{tr("selfCheck.description")}</p>
          </div>
          <Button onClick={() => void run()} disabled={busy}>
            <ArrowClockwiseIcon className={busy ? "spin" : ""} />
            {busy ? tr("selfCheck.running") : tr("selfCheck.run")}{" "}
          </Button>
        </div>
        {error && (
          <div className="error-banner" role="alert">
            {error}
          </div>
        )}
        {report && (
          <div className="self-check-summary">
            <span className={`status-pill ${statusClass(report.status)}`}>
              {tr(`selfCheck.status.${report.status}`)}
            </span>
            <span className="muted">
              {tr("selfCheck.checkedAt", {
                v0: new Date(report.checkedAt).toLocaleString(),
              })}
            </span>
          </div>
        )}
      </section>

      {!report && !busy && !error && (
        <section className="panel settings-panel self-check-empty">
          <p className="muted">{tr("selfCheck.empty")}</p>
        </section>
      )}

      {report && (
        <section className="panel settings-panel self-check-results">
          <h2>{tr("selfCheck.results")} </h2>
          <ul className="self-check-list">
            {report.checks.map((check) => (
              <li className="self-check-item" key={check.id}>
                <div className="self-check-item-head">
                  <strong>{check.label}</strong>
                  <div className="self-check-meta">
                    {check.latencyMs !== undefined && (
                      <span className="muted">{check.latencyMs} ms</span>
                    )}
                    <span className={`status-pill ${statusClass(check.status)}`}>
                      {tr(`selfCheck.status.${check.status}`)}
                    </span>
                  </div>
                </div>
                <p className="muted">{check.detail}</p>
                {check.error && <pre className="self-check-error">{check.error}</pre>}
              </li>
            ))}
          </ul>
        </section>
      )}

      <RoutingView settings={settings} />
    </div>
  );
}

function RouteView({
  label,
  value,
  providers,
  optional = false,
}: {
  label: string;
  value: ModelSelection | null;
  providers: ProviderConfig[];
  optional?: boolean;
}) {
  useLocale();
  const provider = providers.find((p) => p.id === value?.providerId);
  return (
    <div className="model-picker">
      <label>
        {tr(label)}
        <input
          readOnly
          aria-label={`${tr(label)} Provider`}
          value={
            provider?.name ??
            (optional ? tr("model.inheritWorker") : tr("common.notConfigured"))
          }
        />
      </label>
      <label>
        {tr("model.modelId")}{" "}
        <input
          readOnly
          aria-label={tr("model.modelOf", { v0: label })}
          value={value?.model ?? ""}
          placeholder={tr("common.notConfigured")}
        />
      </label>
    </div>
  );
}

function RoutingView({ settings }: Props) {
  useLocale();
  return (
    <section className="panel settings-panel model-routing">
      <h2>
        <CpuIcon />
        {tr("model.routing")}{" "}
      </h2>
      <p className="muted">
        {tr("model.routingNote")}{" "}
      </p>
      <div className="settings-form">
        <div className="settings-explainer">
          <LockIcon size={18} />
          <span>{tr("system.readOnlyConfig")}</span>
        </div>
        <RouteView
          label="Router"
          providers={settings.providers}
          value={settings.routing.router}
        />
        <RouteView
          label={tr("model.defaultWorker")}
          providers={settings.providers}
          value={settings.routing.worker}
        />
        <RouteView
          label="Watchdog"
          providers={settings.providers}
          value={settings.routing.watchdog ?? null}
          optional
        />
      </div>
    </section>
  );
}
