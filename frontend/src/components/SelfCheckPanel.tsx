import { t as tr, useLocale } from "../i18n";
import { useEffect, useRef, useState } from "react";
import {
  ArrowClockwiseIcon,
  CpuIcon,
  FloppyDiskIcon,
  HeartbeatIcon,
} from "@phosphor-icons/react";
import {
  api,
  type ModelRouting,
  type ModelSelection,
  type ProviderConfig,
  type RuntimeSettings,
  type SelfCheckReport,
  type SelfCheckStatus,
} from "../api";
import { Button } from "./ui/button";

type Props = {
  settings: RuntimeSettings;
  profiles: string[];
  onSaved: (settings: RuntimeSettings) => void;
};

function statusClass(status: SelfCheckStatus): string {
  if (status === "ok") return "success";
  if (status === "error") return "failed";
  if (status === "warning") return "warning";
  return "";
}

export function SelfCheckPanel({ settings, profiles, onSaved }: Props) {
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

      <RoutingEditor
        settings={settings}
        profiles={profiles}
        onSaved={onSaved}
      />
    </div>
  );
}

function ModelPicker({
  label,
  value,
  providers,
  onChange,
  optional = false,
}: {
  label: string;
  value: ModelSelection | null;
  providers: ProviderConfig[];
  onChange: (v: ModelSelection | null) => void;
  optional?: boolean;
}) {
  useLocale();
  const p = providers.find((p) => p.id === value?.providerId);
  return (
    <div className="model-picker">
      <label>
        {tr(label)}
        <select
          aria-label={`${tr(label)} Provider`}
          value={value?.providerId ?? ""}
          onChange={(e) => {
            const p = providers.find((p) => p.id === e.target.value);
            onChange(p ? { providerId: p.id, model: p.models[0] ?? "" } : null);
          }}
        >
          <option value="">
            {optional ? tr("model.inheritWorker") : tr("model.selectProvider")}
          </option>
          {providers.map((p) => (
            <option value={p.id} key={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        {tr("model.modelId")}{" "}
        <input
          aria-label={tr("model.modelOf", { v0: label })}
          list={`models-${tr(label)}`}
          value={value?.model ?? ""}
          disabled={!value}
          onChange={(e) =>
            value && onChange({ ...value, model: e.target.value })
          }
          placeholder={tr("model.modelPlaceholder")}
        />
        <datalist id={`models-${tr(label)}`}>
          {p?.models.map((m) => (
            <option value={m} key={m} />
          ))}
        </datalist>
      </label>
    </div>
  );
}

function RoutingEditor({ settings, profiles, onSaved }: Props) {
  useLocale();
  const [routing, setRouting] = useState<ModelRouting>(settings.routing);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  return (
    <section className="panel settings-panel model-routing">
      <h2>
        <CpuIcon />
        {tr("model.routing")}{" "}
      </h2>
      <p className="muted">
        {tr("model.routingNote")}{" "}
      </p>
      <form
        className="settings-form"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError("");
          try {
            const s = await api.saveRouting(routing);
            onSaved(s);
            setNotice(tr("model.routingSaved"));
          } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        <ModelPicker
          label="Router"
          providers={settings.providers}
          value={routing.router}
          onChange={(v) => setRouting((r) => ({ ...r, router: v }))}
        />
        <ModelPicker
          label={tr("model.defaultWorker")}
          providers={settings.providers}
          value={routing.worker}
          onChange={(v) => setRouting((r) => ({ ...r, worker: v }))}
        />
        <ModelPicker
          label="Watchdog"
          providers={settings.providers}
          value={routing.watchdog ?? null}
          optional
          onChange={(v) => setRouting((r) => ({ ...r, watchdog: v }))}
        />
        {profiles.map((profile) => (
          <ModelPicker
            key={profile}
            label={profile}
            optional
            providers={settings.providers}
            value={routing.profiles[profile] ?? null}
            onChange={(v) =>
              setRouting((r) => {
                const profiles = { ...r.profiles };
                if (v) profiles[profile] = v;
                else delete profiles[profile];
                return { ...r, profiles };
              })
            }
          />
        ))}
        <div className="form-action-row">
          <Button
            disabled={busy || !routing.router?.model || !routing.worker?.model}
            type="submit"
          >
            <FloppyDiskIcon />
            {tr("model.routingSave")}{" "}
          </Button>
        </div>
        {error && (
          <div role="alert" className="error-banner">
            {error}
          </div>
        )}
        {notice && (
          <div className="save-notice" role="status">
            {notice}
          </div>
        )}
      </form>
    </section>
  );
}
