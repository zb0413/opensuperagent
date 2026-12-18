import { useCallback, useEffect, useState } from "react";
import {
  CaretDownIcon,
  CheckCircleIcon,
  InfoIcon,
  WarningCircleIcon,
} from "@phosphor-icons/react";
import { t as tr, useLocale } from "../i18n";
import {
  api,
  type FeishuConfigDetails,
  type FeishuConfigUpdateInput,
} from "../api";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";
import { FeishuSetupWizard } from "./FeishuSetupWizard";
import { time } from "../lib/presentation";

const connectionLabels: Record<string, string> = {
  disabled: "common.disabled",
  webhook: "adapter.webhookMode",
  idle: "adapter.notConnected",
  connecting: "adapter.connecting",
  connected: "adapter.connected",
  reconnecting: "adapter.reconnecting",
  failed: "adapter.connectFailed",
};

function parseList(value: string): string[] {
  return [
    ...new Set(
      value
        .split(/[\n,]/)
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ];
}

function ReadOnly({ label, value }: { label: string; value: string }) {
  return (
    <div className="feishu-detail-field">
      <dt>{label}</dt>
      <dd>
        <code>{value || "—"}</code>
      </dd>
    </div>
  );
}

export function FeishuConfigDialog({
  open,
  onOpenChange,
  onChanged,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChanged?: () => void | Promise<void>;
}) {
  useLocale();
  const [details, setDetails] = useState<FeishuConfigDetails | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [chats, setChats] = useState("");
  const [actors, setActors] = useState("");
  const [botOpenId, setBotOpenId] = useState("");
  const [allowP2P, setAllowP2P] = useState(false);
  const [reauthOpen, setReauthOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      const next = await api.feishuDetails();
      setDetails(next);
      setChats(next.config.chats.join("\n"));
      setActors(next.config.actors.join("\n"));
      setBotOpenId(next.config.botOpenId);
      setAllowP2P(next.config.allowP2P);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void load();
  }, [open, load]);

  async function save() {
    setBusy(true);
    setError("");
    setNotice("");
    const input: FeishuConfigUpdateInput = {
      chats: parseList(chats),
      actors: parseList(actors),
      botOpenId: botOpenId.trim(),
      allowP2P,
    };
    try {
      setDetails(await api.feishuUpdate(input));
      setNotice(tr("adapter.detailSaved"));
      await Promise.resolve(onChanged?.());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function repairSubscription() {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const status = await api.feishuEnsureEvents();
      await load();
      setNotice(
        status.state === "ok"
          ? tr("adapter.eventSubRepaired")
          : tr("adapter.eventSubRepairFailed"),
      );
      await Promise.resolve(onChanged?.());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const connection = details?.connection;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[88vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{tr("adapter.detailTitle")}</DialogTitle>
          <DialogDescription>{tr("adapter.detailIntro")}</DialogDescription>
        </DialogHeader>

        {!details ? (
          <p className="feishu-detail-muted">
            {error || tr("adapter.detailLoading")}
          </p>
        ) : (
          <div className="feishu-detail">
            <section className="feishu-detail-section">
              <h3>{tr("adapter.detailConfigTitle")}</h3>
              <dl className="feishu-detail-grid">
                <ReadOnly
                  label={tr("adapter.detailAppId")}
                  value={details.config.appId}
                />
                <ReadOnly
                  label={tr("adapter.eventMode")}
                  value={
                    details.config.receiveMode === "webhook"
                      ? tr("adapter.webhookOption")
                      : tr("adapter.wsOption")
                  }
                />
                <ReadOnly
                  label={tr("adapter.detailAppSecret")}
                  value={
                    details.config.appSecretConfigured
                      ? tr("adapter.saved")
                      : tr("common.notConfigured")
                  }
                />
                <ReadOnly
                  label={tr("adapter.detailApiBaseUrl")}
                  value={details.config.apiBaseUrl}
                />
              </dl>
              <p className="feishu-detail-note">
                <InfoIcon size={13} /> {tr("adapter.detailSecretNote")}
              </p>
              <div className="feishu-detail-form">
                <label className="feishu-setup-field">
                  <span>{tr("adapter.field.feishuChats")}</span>
                  <textarea
                    rows={3}
                    value={chats}
                    onChange={(event) => setChats(event.target.value)}
                  />
                  <small>{tr("adapter.listPlaceholder")}</small>
                </label>
                <label className="feishu-setup-field">
                  <span>{tr("adapter.oneClickActors")}</span>
                  <textarea
                    rows={3}
                    value={actors}
                    onChange={(event) => setActors(event.target.value)}
                  />
                </label>
                <label className="feishu-setup-field">
                  <span>{tr("adapter.field.feishuBotOpenId")}</span>
                  <input
                    value={botOpenId}
                    onChange={(event) => setBotOpenId(event.target.value)}
                  />
                  <small>{tr("adapter.field.feishuBotOpenIdHelp")}</small>
                </label>
                <label className="feishu-detail-check">
                  <input
                    type="checkbox"
                    checked={allowP2P}
                    onChange={(event) => setAllowP2P(event.target.checked)}
                  />
                  <span>{tr("adapter.oneClickAllowP2P")}</span>
                </label>
                <div className="feishu-detail-actions">
                  <Button
                    type="button"
                    size="sm"
                    disabled={busy}
                    onClick={() => void save()}
                  >
                    {busy ? tr("common.saving") : tr("adapter.detailSave")}
                  </Button>
                </div>
              </div>
            </section>

            <section className="feishu-detail-section">
              <h3>{tr("adapter.detailIdentityTitle")}</h3>
              <dl className="feishu-detail-grid">
                <ReadOnly
                  label={tr("adapter.detailAppName")}
                  value={details.appInfo.appName ?? ""}
                />
                <ReadOnly
                  label={tr("adapter.detailBotName")}
                  value={details.appInfo.botName ?? ""}
                />
                <ReadOnly
                  label={tr("adapter.field.feishuBotOpenId")}
                  value={details.appInfo.botOpenId ?? ""}
                />
              </dl>
              {details.appInfo.issue && (
                <p className="feishu-detail-warning" role="status">
                  <WarningCircleIcon size={13} /> {details.appInfo.issue}
                </p>
              )}
              {details.chatWarning && (
                <p className="feishu-detail-warning" role="status">
                  <WarningCircleIcon size={13} /> {details.chatWarning}
                </p>
              )}
              {details.chats.length > 0 && (
                <div className="feishu-detail-chats">
                  <b>{tr("adapter.botChats")}</b>
                  {details.chats.map((chat) => (
                    <p key={chat.id}>
                      {chat.name} <code>{chat.id}</code>
                    </p>
                  ))}
                </div>
              )}
            </section>

            <section className="feishu-detail-section">
              <h3>{tr("adapter.detailDiagnosticsTitle")}</h3>
              <dl className="feishu-detail-grid">
                <ReadOnly
                  label={tr("adapter.detailState")}
                  value={
                    connection
                      ? tr(connectionLabels[connection.state] ?? "adapter.notConnected")
                      : tr("adapter.readingStatus")
                  }
                />
                <ReadOnly
                  label={tr("adapter.receivedPrefix")}
                  value={String(connection?.receivedEvents ?? 0)}
                />
                <ReadOnly
                  label={tr("adapter.ignoredPrefix")}
                  value={String(connection?.ignoredEvents ?? 0)}
                />
                <ReadOnly
                  label={tr("adapter.lastEvent")}
                  value={
                    connection?.lastEventAt ? time(connection.lastEventAt) : ""
                  }
                />
              </dl>
              {details.eventSubscription &&
                details.eventSubscription.state !== "ok" && (
                <div className="feishu-detail-event-sub">
                  <p className="feishu-detail-warning" role="status">
                    <WarningCircleIcon size={13} />{" "}
                    {tr("adapter.eventSubWarning", {
                      v0:
                        details.eventSubscription.message ||
                        tr("adapter.eventSubNotChecked"),
                    })}
                  </p>
                  <div className="feishu-detail-actions">
                    <Button
                      type="button"
                      size="sm"
                      disabled={busy}
                      onClick={() => void repairSubscription()}
                    >
                      {busy
                        ? tr("adapter.eventSubRepairing")
                        : tr("adapter.eventSubRepair")}
                    </Button>
                  </div>
                </div>
              )}
              {connection?.lastIgnoredReason && (
                <p className="feishu-detail-warning" role="status">
                  {tr("adapter.lastIgnoredReason", {
                    v0: connection.lastIgnoredReason,
                  })}
                </p>
              )}
              {connection?.lastError && (
                <p className="feishu-detail-warning" role="alert">
                  {connection.lastError}
                </p>
              )}
            </section>

            <section className="feishu-detail-section">
              <button
                type="button"
                className="feishu-detail-collapse"
                onClick={() => setReauthOpen((value) => !value)}
              >
                <CaretDownIcon
                  size={14}
                  className={reauthOpen ? "feishu-detail-caret open" : "feishu-detail-caret"}
                />
                {tr("adapter.detailReauthTitle")}
              </button>
              {reauthOpen && (
                <FeishuSetupWizard
                  onChanged={async () => {
                    await load();
                    await Promise.resolve(onChanged?.());
                  }}
                />
              )}
            </section>

            {notice && (
              <p className="save-notice" role="status">
                <CheckCircleIcon size={15} /> {notice}
              </p>
            )}
            {error && (
              <p className="error-banner" role="alert">
                {error}
              </p>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
