import { t as tr, useLocale } from "../i18n";
import { useEffect, useState } from "react";
import { MagnifyingGlassIcon } from "@phosphor-icons/react";
import { api, type InboundMessage } from "../api";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";
import { EmptyState } from "./shared";
import { MessageList } from "./MessageList";

const PAGE_SIZE = 100;

export function WatchdogMessagesDialog({
  open,
  onClose,
  onTask,
}: {
  open: boolean;
  onClose: () => void;
  onTask: (id: string) => void;
}) {
  useLocale();
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const [messages, setMessages] = useState<InboundMessage[]>([]);
  const [total, setTotal] = useState(0);
  const [loadedKey, setLoadedKey] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);

  const key = `${query}:${offset}`;
  const loading = loadedKey !== key;

  const closeDialog = () => {
    onClose();
    setSearch("");
    setQuery("");
    setOffset(0);
    setLoadedKey("");
    setMessages([]);
    setTotal(0);
    setError("");
  };

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    api
      .messages("watchdog", offset, query)
      .then((r) => {
        if (!cancelled) {
          setMessages(r.messages);
          setTotal(r.total);
          setError("");
        }
      })
      .catch((e) => {
        if (!cancelled) setError(String(e));
      })
      .finally(() => {
        if (!cancelled) setLoadedKey(key);
      });
    return () => {
      cancelled = true;
    };
  }, [open, offset, query, key]);

  return (
    <Dialog open={open} onOpenChange={(next) => !next && closeDialog()}>
      <DialogContent className="watchdog-dialog">
        <DialogHeader>
          <DialogTitle>{tr("watchdogMessages.title")}</DialogTitle>
          <DialogDescription>
            {tr("watchdogMessages.description")}
          </DialogDescription>
        </DialogHeader>
        <div className="list-toolbar">
          <div className="search-input">
            <MagnifyingGlassIcon size={17} />
            <input
              placeholder={tr("watchdogMessages.searchPlaceholder")}
              aria-label={tr("watchdogMessages.searchAria")}
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setOffset(0);
              }}
            />
          </div>
        </div>
        {error && <div className="error-banner">{error}</div>}
        <div className="watchdog-dialog-body">
          {!messages.length ? (
            <EmptyState
              title={
                loading ? tr("connections.loading") : tr("watchdogMessages.empty")
              }
            >
              {tr("watchdogMessages.emptyHint")}
            </EmptyState>
          ) : (
            <MessageList
              messages={messages}
              onTask={(id) => {
                closeDialog();
                onTask(id);
              }}
            />
          )}
        </div>
        <div className="list-footer">
          {offset + (messages.length ? 1 : 0)}–{offset + messages.length} / {total}{" "}
          {tr("connections.countMessages")}{" "}
          <div className="pagination">
            <Button
              variant="outline"
              size="sm"
              disabled={!offset}
              onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
            >
              {tr("connections.prevPage")}{" "}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={offset + messages.length >= total}
              onClick={() => setOffset(offset + PAGE_SIZE)}
            >
              {tr("connections.nextPage")}{" "}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
