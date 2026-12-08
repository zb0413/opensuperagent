import { t as tr, useLocale } from "../i18n";
import { useEffect, useState } from "react";
import { MagnifyingGlassIcon } from "@phosphor-icons/react";
import {
  api,
  type InboundMessage,
  type RuntimeComponentKind,
} from "../api";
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

const DIALOG_TEXT: Record<
  RuntimeComponentKind,
  {
    title: string;
    description: string;
    searchPlaceholder: string;
    searchAria: string;
    empty: string;
    emptyHint: string;
  }
> = {
  watchdog: {
    title: "watchdogMessages.title",
    description: "watchdogMessages.description",
    searchPlaceholder: "watchdogMessages.searchPlaceholder",
    searchAria: "watchdogMessages.searchAria",
    empty: "watchdogMessages.empty",
    emptyHint: "watchdogMessages.emptyHint",
  },
  router: {
    title: "componentMessages.router.title",
    description: "componentMessages.router.description",
    searchPlaceholder: "componentMessages.router.searchPlaceholder",
    searchAria: "componentMessages.router.searchAria",
    empty: "componentMessages.router.empty",
    emptyHint: "componentMessages.router.emptyHint",
  },
  handoff: {
    title: "componentMessages.handoff.title",
    description: "componentMessages.handoff.description",
    searchPlaceholder: "componentMessages.handoff.searchPlaceholder",
    searchAria: "componentMessages.handoff.searchAria",
    empty: "componentMessages.handoff.empty",
    emptyHint: "componentMessages.handoff.emptyHint",
  },
  delivery: {
    title: "componentMessages.delivery.title",
    description: "componentMessages.delivery.description",
    searchPlaceholder: "componentMessages.delivery.searchPlaceholder",
    searchAria: "componentMessages.delivery.searchAria",
    empty: "componentMessages.delivery.empty",
    emptyHint: "componentMessages.delivery.emptyHint",
  },
};

export function ComponentMessagesDialog({
  kind,
  open,
  onClose,
  onTask,
}: {
  kind: RuntimeComponentKind | null;
  open: boolean;
  onClose: () => void;
  onTask: (id: string) => void;
}) {
  useLocale();
  const activeKind = kind ?? "watchdog";
  const text = DIALOG_TEXT[activeKind];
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

  const key = `${activeKind}:${query}:${offset}`;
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
    if (!open || !kind) return;
    let cancelled = false;
    api
      .messages(kind, offset, query)
      .then((result) => {
        if (!cancelled) {
          setMessages(result.messages ?? []);
          setTotal(result.total ?? 0);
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
  }, [open, kind, offset, query, key]);

  return (
    <Dialog open={open} onOpenChange={(next) => !next && closeDialog()}>
      <DialogContent className="component-messages-dialog">
        <DialogHeader>
          <DialogTitle>{tr(text.title)}</DialogTitle>
          <DialogDescription>{tr(text.description)}</DialogDescription>
        </DialogHeader>
        <div className="list-toolbar">
          <div className="search-input">
            <MagnifyingGlassIcon size={17} />
            <input
              placeholder={tr(text.searchPlaceholder)}
              aria-label={tr(text.searchAria)}
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                setOffset(0);
              }}
            />
          </div>
        </div>
        {error && <div className="error-banner">{error}</div>}
        <div className="component-messages-dialog-body">
          {!messages.length ? (
            <EmptyState title={loading ? tr("connections.loading") : tr(text.empty)}>
              {tr(text.emptyHint)}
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
          {tr("connections.countMessages")}
          <div className="pagination">
            <Button
              variant="outline"
              size="sm"
              disabled={!offset}
              onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
            >
              {tr("connections.prevPage")}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={offset + messages.length >= total}
              onClick={() => setOffset(offset + PAGE_SIZE)}
            >
              {tr("connections.nextPage")}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
