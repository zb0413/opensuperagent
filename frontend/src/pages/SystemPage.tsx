import { t as tr, useLocale } from "../i18n";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  api,
  type Overview,
  type RuntimeSettings,
  type SystemInfo,
} from "../api";
import {
  CpuIcon,
  ShieldCheckIcon,
  ArrowUpRightIcon,
} from "@phosphor-icons/react";
import { Button } from "../components/ui/button";
import { ModelSettings } from "../components/ModelSettings";
import { AdapterSettings } from "../components/AdapterSettings";
import { McpServersPanel } from "../components/McpServersPanel";
import { SelfCheckPanel } from "../components/SelfCheckPanel";
import { PageHeading } from "../components/shared";
export function SystemPage({
  data,
  openToken,
}: {
  data: Overview;
  openToken: () => void;
}) {
  useLocale();
  const [tab, setTab] = useState("runtime");
  const [settings, setSettings] = useState<RuntimeSettings | null>(null);
  const [settingsError, setSettingsError] = useState("");
  const mounted = useRef(true);
  useEffect(() => () => {
    mounted.current = false;
  }, []);
  const loadSettings = useCallback(() => {
    return api
      .settings()
      .then((s) => {
        if (!mounted.current) return;
        setSettings(s);
        setSettingsError("");
      })
      .catch((e) => {
        if (mounted.current) setSettingsError(String(e));
      });
  }, []);
  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);
  const [info, setInfo] = useState<SystemInfo | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let cancelled = false;
    api
      .system()
      .then((r) => {
        if (!cancelled) {
          setInfo(r);
          setError("");
        }
      })
      .catch((e) => {
        if (!cancelled) setError(String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [data.generatedAt]);
  return (
    <>
      <PageHeading
        eyebrow="SYSTEM"
        title={tr("system.title")}
        description={tr(
          "system.description",
        )}
      />
      {settingsError && <div className="error-banner">{settingsError}</div>}
      <p className="muted">{tr("system.readOnlyConfig")}</p>
      {settings ? (
        <SelfCheckPanel settings={settings} />
      ) : (
        !settingsError && <div className="loading-state">{tr("system.loadingSettings")}</div>
      )}
      <div className="settings-tabs tab-bar">
        <button
          className={tab === "runtime" ? "active" : ""}
          onClick={() => setTab("runtime")}
        >
          {tr("system.tabRuntime")}{" "}
        </button>
        <button
          className={tab === "models" ? "active" : ""}
          onClick={() => setTab("models")}
        >
          {tr("system.tabModels")}{" "}
        </button>
        <button
          className={tab === "adapters" ? "active" : ""}
          onClick={() => setTab("adapters")}
        >
          {tr("system.tabAdapters")}{" "}
        </button>
        <button
          className={tab === "mcp" ? "active" : ""}
          onClick={() => setTab("mcp")}
        >
          {tr("system.tabMcp")}{" "}
        </button>
      </div>
      {tab === "models" && settings && <ModelSettings settings={settings} />}
      {tab === "adapters" && settings && (
        <AdapterSettings settings={settings} onChanged={loadSettings} />
      )}
      {tab === "mcp" && <McpServersPanel />}
      {tab === "runtime" && (
        <div className="settings-grid">
          <section className="panel settings-panel">
            <h2>
              <CpuIcon />
              {tr("system.instance")}{" "}
            </h2>
            {error && <div className="error-banner">{error}</div>}
            <dl>
              <dt>{tr("system.runMode")}</dt>
              <dd>
                {data.agent === "llm"
                  ? tr("system.modeLlm")
                  : tr("system.modeUnconfigured")}
              </dd>
              <dt>{tr("system.listen")}</dt>
              <dd>{info?.listen ?? tr("system.loading")}</dd>
              <dt>{tr("system.dataDir")}</dt>
              <dd>
                <code>{info?.dataRoot ?? tr("system.loading")}</code>
              </dd>
              <dt>{tr("system.capacity")}</dt>
              <dd>
                {data.stats.active} / {data.stats.capacity}
              </dd>
              <dt>Worker / Skills</dt>
              <dd>
                {data.definitions.length} / {data.skills.length}
              </dd>
            </dl>
          </section>
          <section className="panel settings-panel">
            <h2>
              <ShieldCheckIcon />
              {tr("system.connection")}{" "}
            </h2>
            <p className="muted">
              {tr("system.tokenNote")}
            </p>
            <Button variant="outline" onClick={openToken}>
              {tr("system.tokenManage")}{" "}
              <ArrowUpRightIcon />
            </Button>
            <dl>
              <dt>{tr("system.unknownOps")}</dt>
              <dd>{info?.unknownOps ?? 0}</dd>
              <dt>{tr("system.pendingDeliveries")}</dt>
              <dd>{info?.pendingDeliveries ?? 0}</dd>
              <dt>{tr("system.externalChannels")}</dt>
              <dd>{tr("system.seeConnections")}</dd>
            </dl>
          </section>
        </div>
      )}
    </>
  );
}
