import { useEffect, useRef, useState } from "react";
import { ArrowSquareOutIcon, CheckCircleIcon } from "@phosphor-icons/react";
import { t as tr, useLocale } from "../i18n";
import { api, type FeishuSetupSession } from "../api";
import { Button } from "./ui/button";

const POLL_MS = 1500;
const ACTIVE = new Set(["waiting_scan", "configuring", "ready"]);

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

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

function WarningNotice({ session }: { session: FeishuSetupSession }) {
  if (!session.warning) return null;
  return (
    <div className="error-banner" role="alert">
      {session.warning === "chat_listing"
        ? tr("adapter.oneClickChatListingWarning")
        : tr("adapter.oneClickEventSubWarning")}
      {session.warningMessage && (
        <small className="feishu-setup-hint">{session.warningMessage}</small>
      )}
    </div>
  );
}

export function FeishuSetupWizard({
  onChanged,
}: {
  onChanged?: () => void | Promise<void>;
}) {
  useLocale();
  const [session, setSession] = useState<FeishuSetupSession | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [actors, setActors] = useState("");
  const [botOpenId, setBotOpenId] = useState("");
  const [allowP2P, setAllowP2P] = useState(true);
  const timer = useRef<number | null>(null);
  const sessionId = session?.sessionId;
  const sessionStatus = session?.status;

  useEffect(() => {
    if (
      !sessionId ||
      (sessionStatus !== "waiting_scan" && sessionStatus !== "configuring")
    )
      return;
    let active = true;
    let stop = false;
    const poll = () => {
      timer.current = window.setTimeout(() => {
        api
          .feishuSetupStatus(sessionId)
          .then((next) => {
            if (!active) return;
            setSession(next);
            if (next.status === "ready") {
              setSelected((next.chats ?? []).map((chat) => chat.id));
              stop = true;
            } else if (next.status !== "waiting_scan" && next.status !== "configuring")
              stop = true;
          })
          .catch((e) => {
            if (!active) return;
            stop = true;
            setError(message(e));
            console.error(e);
          })
          .finally(() => {
            if (active && !stop) poll();
          });
      }, POLL_MS);
    };
    poll();
    return () => {
      active = false;
      if (timer.current !== null) {
        clearTimeout(timer.current);
        timer.current = null;
      }
    };
  }, [sessionId, sessionStatus]);

  function start() {
    setBusy(true);
    setError("");
    api
      .feishuSetupStart()
      .then((next) => {
        setSession(next);
        setSelected([]);
      })
      .catch((e) => {
        setError(message(e));
        console.error(e);
      })
      .finally(() => setBusy(false));
  }

  function cancel() {
    if (!session) return;
    setBusy(true);
    api
      .feishuSetupCancel(session.sessionId)
      .then(() =>
        setSession((current) =>
          current ? { ...current, status: "cancelled" } : current,
        ),
      )
      .catch((e) => {
        setError(message(e));
        console.error(e);
      })
      .finally(() => setBusy(false));
  }

  function complete() {
    if (!session) return;
    if (!selected.length && !allowP2P) {
      setError(tr("adapter.oneClickNoChats"));
      return;
    }
    setBusy(true);
    setError("");
    api
      .feishuSetupComplete({
        sessionId: session.sessionId,
        chats: selected,
        actors: parseList(actors),
        botOpenId: botOpenId.trim() || undefined,
        allowP2P,
      })
      .then((next) => {
        setSession(next);
        void Promise.resolve(onChanged?.()).catch(console.error);
      })
      .catch((e) => {
        setError(message(e));
        console.error(e);
      })
      .finally(() => setBusy(false));
  }

  function copyLink() {
    if (!session?.url) return;
    void navigator.clipboard?.writeText(session.url).catch(console.error);
  }

  const toggleChat = (id: string) =>
    setSelected((current) =>
      current.includes(id)
        ? current.filter((chat) => chat !== id)
        : [...current, id],
    );

  return (
    <section className="feishu-setup">
      <div className="feishu-setup-head">
        <div>
          <b>{tr("adapter.oneClickSetup")}</b>
          <span>{tr("adapter.oneClickIntro")}</span>
        </div>
        {!session && (
          <Button type="button" size="sm" disabled={busy} onClick={start}>
            {busy ? tr("adapter.oneClickStarting") : tr("adapter.oneClickStart")}
          </Button>
        )}
      </div>
      <small>{tr("adapter.oneClickNote")}</small>
      {session?.status === "waiting_scan" && (
        <div className="feishu-setup-step">
          <p>{tr("adapter.oneClickScan")}</p>
          {session.url ? (
            <>
              <a
                className="feishu-setup-link"
                href={session.url}
                target="_blank"
                rel="noreferrer"
              >
                {tr("adapter.oneClickLink")} <ArrowSquareOutIcon size={12} />
              </a>
              <code>{session.url}</code>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={copyLink}
              >
                {tr("adapter.oneClickCopy")}
              </Button>
            </>
          ) : (
            <p>{tr("adapter.oneClickPreparing")}</p>
          )}
          <p>{tr("adapter.oneClickWaiting", { v0: session.expireIn ?? 0 })}</p>
        </div>
      )}
      {session?.status === "configuring" && (
        <div className="feishu-setup-step">
          <p>{tr("adapter.oneClickConfiguring")}</p>
        </div>
      )}
      {session?.status === "ready" && (
        <div className="feishu-setup-step">
          <p>{tr("adapter.oneClickReady")}</p>
          <WarningNotice session={session} />
          <label className="feishu-setup-chat">
            <input
              type="checkbox"
              checked={allowP2P}
              onChange={(event) => setAllowP2P(event.target.checked)}
            />
            <span>{tr("adapter.oneClickAllowP2P")}</span>
          </label>
          <small className="feishu-setup-hint">
            {tr("adapter.oneClickP2PHelp")}
          </small>
          {!(session.chats ?? []).length && (
            <small className="feishu-setup-hint">
              {session.warningMessage || tr("adapter.oneClickNoChatsHint")}
            </small>
          )}
          <div className="feishu-setup-chats">
            {(session.chats ?? []).map((chat) => (
              <label key={chat.id} className="feishu-setup-chat">
                <input
                  type="checkbox"
                  checked={selected.includes(chat.id)}
                  onChange={() => toggleChat(chat.id)}
                />
                <span>{chat.name || chat.id}</span>
                <code>{chat.id}</code>
              </label>
            ))}
          </div>
          <label className="feishu-setup-field">
            <span>{tr("adapter.oneClickActors")}</span>
            <textarea
              rows={3}
              value={actors}
              onChange={(event) => setActors(event.target.value)}
            />
          </label>
          <label className="feishu-setup-field">
            <span>{tr("adapter.oneClickBotOpenId")}</span>
            <input
              value={botOpenId}
              onChange={(event) => setBotOpenId(event.target.value)}
            />
          </label>
        </div>
      )}
      {session?.status === "completed" && (
        <>
          <div className="save-notice">
            <CheckCircleIcon size={15} />
            {tr("adapter.oneClickCompleted")}
          </div>
          <WarningNotice session={session} />
        </>
      )}
      {session?.status === "failed" && (
        <div className="error-banner" role="alert">
          {tr("adapter.oneClickFailed", { v0: session.error ?? "" })}
        </div>
      )}
      {session?.status === "expired" && (
        <div className="error-banner" role="alert">
          {tr("adapter.oneClickExpired")}
        </div>
      )}
      {session?.status === "cancelled" && (
        <div className="save-notice">{tr("adapter.oneClickCancelled")}</div>
      )}
      {error && (
        <div className="error-banner" role="alert">
          {error}
        </div>
      )}
      {session && (
        <div className="feishu-setup-actions">
          {session.status === "ready" && (
            <Button type="button" size="sm" disabled={busy} onClick={complete}>
              {busy
                ? tr("adapter.oneClickSaving")
                : tr("adapter.oneClickSave")}
            </Button>
          )}
          {ACTIVE.has(session.status) && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={cancel}
            >
              {tr("adapter.oneClickCancel")}
            </Button>
          )}
          {!ACTIVE.has(session.status) && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={start}
            >
              {tr("adapter.oneClickRetry")}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
