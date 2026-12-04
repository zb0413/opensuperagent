import { t as tr, useLocale } from "../i18n";
import { useState } from "react";
import { CpuIcon, KeyIcon, LockIcon } from "@phosphor-icons/react";
import type { RuntimeSettings } from "../api";

type Props = {
  settings: RuntimeSettings;
};

export function ModelSettings({ settings }: Props) {
  useLocale();
  const [selected, setSelected] = useState(settings.providers[0]?.id ?? "");
  const provider = settings.providers.find((p) => p.id === selected);
  return (
    <div className="model-settings">
      <div className="settings-explainer">
        <LockIcon size={18} />
        <span>{tr("model.explainer")}</span>
      </div>
      <section className="panel provider-section">
        <div className="section-title">
          <div>
            <h2>LLM Providers</h2>
            <span>
              {settings.providers.length} {tr("model.countProviders")}
            </span>
          </div>
        </div>
        <div className="provider-layout">
          <div className="provider-list">
            {settings.providers.map((p) => (
              <button
                className={selected === p.id ? "active" : ""}
                key={p.id}
                onClick={() => setSelected(p.id)}
              >
                <CpuIcon size={19} />
                <span>
                  <strong>{p.name}</strong>
                  <small>
                    {p.protocol === "anthropic"
                      ? "Anthropic Messages"
                      : "OpenAI Compatible"}
                  </small>
                </span>
                {p.apiKeyConfigured && <KeyIcon size={13} />}
              </button>
            ))}
            {!settings.providers.length && (
              <p className="muted">{tr("model.emptyProviders")}</p>
            )}
          </div>
          {provider ? (
            <div className="provider-editor settings-form">
              <div className="form-heading">
                <h3>{provider.name}</h3>
                <span className="key-status">
                  <KeyIcon size={12} />
                  {provider.apiKeyConfigured
                    ? tr("model.keyConfigured")
                    : tr("model.noKey")}
                </span>
              </div>
              <dl>
                <dt>Provider ID</dt>
                <dd>
                  <code>{provider.id}</code>
                </dd>
                <dt>{tr("model.protocol")}</dt>
                <dd>
                  {provider.protocol === "anthropic"
                    ? "Anthropic Messages"
                    : "OpenAI Compatible"}
                </dd>
                <dt>Base URL</dt>
                <dd>
                  <code>{provider.baseUrl}</code>
                </dd>
                <dt>{tr("model.modelList")}</dt>
                <dd>
                  {provider.models.length ? (
                    <code>{provider.models.join(", ")}</code>
                  ) : (
                    "—"
                  )}
                </dd>
                <dt>{tr("model.maxTokens")}</dt>
                <dd>{provider.maxTokens}</dd>
                <dt>Context Window</dt>
                <dd>{provider.contextWindow ?? "—"}</dd>
                <dt>Temperature</dt>
                <dd>{provider.temperature ?? "—"}</dd>
                <dt>Top P</dt>
                <dd>{provider.topP ?? "—"}</dd>
                <dt>Sampling Params</dt>
                <dd>
                  {Object.keys(provider.samplingParams ?? {}).length ? (
                    <code>
                      {Object.entries(provider.samplingParams ?? {})
                        .map(([key, value]) => `${key}=${String(value)}`)
                        .join(", ")}
                    </code>
                  ) : (
                    "—"
                  )}
                </dd>
              </dl>
            </div>
          ) : (
            !settings.providers.length && null
          )}
        </div>
      </section>
    </div>
  );
}
