import { t as tr, useLocale } from "../i18n";
import { useState, useEffect } from "react";
import {
  CheckCircleIcon,
  LockIcon,
  ShieldCheckIcon,
  ArrowSquareOutIcon,
} from "@phosphor-icons/react";
import { api, type RuntimeSettings, type FeishuConnectionStatus } from "../api";
import { Button } from "./ui/button";
import { FeishuSetupWizard } from "./FeishuSetupWizard";
import { SourceIcon } from "./shared";
import { sourceName, time } from "../lib/presentation";

type AdapterId = "github" | "feishu" | "webhook";
type Field = {
  id: string;
  label: string;
  secret?: boolean;
  list?: boolean;
  placeholder?: string;
  help?: string;
};
const fields: Record<AdapterId, Field[]> = {
  github: [
    {
      id: "apiBaseUrl",
      label: "GitHub API URL",
      placeholder: "https://api.github.com",
    },
    {
      id: "token",
      label: "GitHub Token",
      secret: true,
      help: "adapter.field.githubTokenHelp",
    },
    { id: "webhookSecret", label: "Webhook Secret", secret: true },
    {
      id: "repos",
      label: "adapter.field.githubRepos",
      list: true,
      placeholder: "owner/repo",
    },
    {
      id: "actors",
      label: "adapter.field.githubActors",
      list: true,
      placeholder: "adapter.field.githubActorsPlaceholder",
    },
    {
      id: "mention",
      label: "adapter.field.githubMention",
      placeholder: "@opensuperagent",
    },
    {
      id: "botLogin",
      label: "adapter.field.githubBotLogin",
      help: "adapter.field.githubBotLoginHelp",
    },
  ],
  feishu: [
    {
      id: "apiBaseUrl",
      label: "adapter.field.feishuApiUrl",
      placeholder: "https://open.feishu.cn/open-apis",
    },
    { id: "appId", label: "App ID" },
    { id: "appSecret", label: "App Secret", secret: true },
    { id: "verificationToken", label: "Verification Token", secret: true },
    {
      id: "encryptKey",
      label: "Encrypt Key",
      secret: true,
      help: "adapter.field.feishuEncryptHelp",
    },
    {
      id: "chats",
      label: "adapter.field.feishuChats",
      list: true,
      placeholder: "oc_...",
    },
    {
      id: "actors",
      label: "adapter.field.feishuActors",
      list: true,
      help: "adapter.field.feishuActorsHelp",
    },
    {
      id: "botOpenId",
      label: "adapter.field.feishuBotOpenId",
      help: "adapter.field.feishuBotOpenIdHelp",
    },
  ],
  webhook: [
    { id: "secret", label: "adapter.field.webhookSecret", secret: true },
    {
      id: "callbackUrl",
      label: "adapter.field.webhookCallback",
      placeholder: "https://your-service.example/agent/replies",
      help: "adapter.field.webhookCallbackHelp",
    },
    { id: "outboundSecret", label: "adapter.field.webhookOutbound", secret: true },
    {
      id: "actors",
      label: "adapter.field.webhookActors",
      list: true,
      help: "adapter.field.webhookActorsHelp",
    },
  ],
};

function fieldValue(
  config: Record<string, string | boolean | string[]>,
  field: Field,
): string {
  if (field.secret)
    return config[`${field.id}Configured`]
      ? tr("adapter.saved")
      : tr("common.notConfigured");
  const value = config[field.id];
  if (Array.isArray(value)) return value.length ? value.join(", ") : "—";
  if (value === undefined || value === "") return "—";
  return String(value);
}

export function AdapterSettings({
  settings,
  onChanged,
}: {
  settings: RuntimeSettings;
  onChanged?: () => void | Promise<void>;
}) {
  useLocale();
  const [selected, setSelected] = useState<AdapterId>("github");
  return (
    <section className="panel adapter-section">
      <div className="section-title">
        <div>
          <h2>{tr("adapter.title")}</h2>
          <span>{tr("adapter.meta")}</span>
        </div>
        <ShieldCheckIcon size={18} />
      </div>
      <div className="tab-bar">
        {(["github", "feishu", "webhook"] as const).map((id) => (
          <button
            key={id}
            className={selected === id ? "active" : ""}
            onClick={() => setSelected(id)}
          >
            <SourceIcon source={id} size={16} />
            {sourceName(id)}
            <span>
              {settings.adapters[id].enabled
                ? tr("common.enabled")
                : tr("common.disabled")}
            </span>
          </button>
        ))}
      </div>
      <AdapterView
        key={selected}
        id={selected}
        config={settings.adapters[selected]}
        onChanged={onChanged}
      />
    </section>
  );
}

function AdapterView({
  id,
  config,
  onChanged,
}: {
  id: AdapterId;
  config: Record<string, string | boolean | string[]>;
  onChanged?: () => void | Promise<void>;
}) {
  useLocale();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [chats, setChats] = useState<{ id: string; name: string }[]>([]);
  const [connection, setConnection] = useState<FeishuConnectionStatus | null>(
    null,
  );
  useEffect(() => {
    if (id !== "feishu") return;
    let active = true;
    const update = () => {
      void api
        .feishuStatus()
        .then((status) => {
          if (active) setConnection(status);
        })
        .catch(() => {});
    };
    update();
    const timer = setInterval(update, 3000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [id]);
  const websocket = id === "feishu" && config.receiveMode !== "webhook";
  const connectionLabels: Record<string, string> = {
    disabled: tr("common.disabled"),
    webhook: tr("adapter.webhookMode"),
    idle: tr("adapter.notConnected"),
    connecting: tr("adapter.connecting"),
    connected: tr("adapter.connected"),
    reconnecting: tr("adapter.reconnecting"),
    failed: tr("adapter.connectFailed"),
  };
  async function run(action: "test" | "reconnect") {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      if (action === "reconnect") {
        setConnection(await api.reconnectFeishu());
      } else {
        const result = await api.testAdapter(id);
        setChats(result.chats ?? []);
        setNotice(
          tr("adapter.verifyOk", {
            v0: result.latencyMs,
            v1:
              result.chats?.length === 0 && !result.warning
                ? ` ${tr("adapter.noChats")}`
                : "",
            v2: result.warning ? ` · ${result.warning}` : "",
            v3: result.hasMore ? ` ${tr("adapter.chatsTruncated")}` : "",
          }),
        );
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  const hookUrl = `${location.origin}/hooks/${id}`;
  return (
    <div className="adapter-editor">
      <div className="settings-explainer">
        <LockIcon size={18} />
        <span>{tr("system.readOnlyConfig")}</span>
      </div>
      {id === "feishu" && <FeishuSetupWizard onChanged={onChanged} />}
      <div className="adapter-endpoint">
        {websocket ? (
          <>
            <span>{tr("adapter.feishuWs")}</span>
            <b role="status">
              {connection
                ? connectionLabels[connection.state]
                : tr("adapter.readingStatus")}
            </b>
            <small>{tr("adapter.wsNote")}</small>
            {connection && (
              <small>
                {tr("adapter.receivedPrefix")} {connection.receivedEvents}{" "}
                {tr("adapter.countEvents")}{" "}
                {tr("adapter.ignoredPrefix")} {connection.ignoredEvents}{" "}
                {tr("adapter.countEvents")}{" "}
                {connection.lastEventAt
                  ? ` ${tr("adapter.lastEvent", {
                      v0: time(connection.lastEventAt),
                    })}`
                  : ""}
                {connection.reconnectAttempts
                  ? ` ${tr("adapter.reconnectAttempts", {
                      v0: connection.reconnectAttempts,
                    })}`
                  : ""}
              </small>
            )}
            {connection?.lastIgnoredReason && (
              <small role="status">
                {tr("adapter.lastIgnoredReason", {
                  v0: connection.lastIgnoredReason,
                })}
              </small>
            )}
            {connection?.lastError && (
              <small role="alert">{connection.lastError}</small>
            )}
          </>
        ) : (
          <>
            <span>{tr("adapter.callbackUrl")}</span>
            <code>{hookUrl}</code>
            <small>{tr("adapter.callbackNote")}</small>
          </>
        )}
      </div>
      <div className="settings-form">
        <dl>
          <dt>
            {tr("common.enable")} {sourceName(id)}
          </dt>
          <dd>{config.enabled ? tr("common.enabled") : tr("common.disabled")}</dd>
          {id === "feishu" && (
            <>
              <dt>{tr("adapter.eventMode")}</dt>
              <dd>
                {config.receiveMode === "webhook"
                  ? tr("adapter.webhookOption")
                  : tr("adapter.wsOption")}
              </dd>
            </>
          )}
          {fields[id]
            .filter(
              (field) =>
                !websocket ||
                !["verificationToken", "encryptKey"].includes(field.id),
            )
            .map((field) => (
              <div key={field.id} className="readonly-field">
                <dt>{tr(field.label)}</dt>
                <dd>
                  <code>{fieldValue(config, field)}</code>
                  {field.help && <small>{tr(field.help)}</small>}
                </dd>
              </div>
            ))}
        </dl>
        <div className="form-action-row">
          {id !== "webhook" && (
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => void run("test")}
            >
              <ShieldCheckIcon />
              {busy ? tr("adapter.verifying") : tr("adapter.verify")}
            </Button>
          )}
          {websocket &&
            connection?.enabled &&
            connection.mode === "websocket" && (
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => void run("reconnect")}
              >
                {tr("adapter.reconnect")}{" "}
              </Button>
            )}
        </div>
        {error && (
          <div role="alert" className="error-banner">
            {error}
          </div>
        )}
        {notice && (
          <div role="status" className="save-notice">
            <CheckCircleIcon size={15} />
            {notice}
          </div>
        )}
        {chats.length > 0 && (
          <div className="adapter-protocol">
            <h3>{tr("adapter.botChats")}</h3>
            {chats.map((chat) => (
              <p key={chat.id}>
                {chat.name} <code>{chat.id}</code>
              </p>
            ))}
          </div>
        )}
      </div>
      <div className="adapter-protocol">
        <h3>{tr("adapter.protocol")}</h3>
        {id === "github" ? (
          <>
            <p>{tr("adapter.githubNote")}</p>
            <p>{tr("adapter.githubWebhook")}</p>
            <a
              href="https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries"
              target="_blank"
              rel="noreferrer"
            >
              {tr("adapter.githubDocs")} <ArrowSquareOutIcon size={12} />
            </a>
          </>
        ) : id === "feishu" ? (
          <>
            <p>
              {tr("adapter.feishuSetup")}{" "}
              {websocket
                ? tr("adapter.feishuWsOption")
                : tr("adapter.feishuHookOption")}
              {tr("adapter.feishuSetupTail")}
            </p>
            <p>
              {websocket ? tr("adapter.wsProtocol") : tr("adapter.hookProtocol")}
              {tr("adapter.replyNote")}
            </p>
            <a
              href="https://open.feishu.cn/document/server-docs/im-v1/message/reply"
              target="_blank"
              rel="noreferrer"
            >
              {tr("adapter.feishuDocs")}
            </a>
          </>
        ) : (
          <>
            <p>{tr("adapter.inboundNote")}</p>
            <pre>{tr("adapter.signatureExample")}</pre>
            <p>{tr("adapter.outboundNote")}</p>
          </>
        )}
      </div>
    </div>
  );
}
