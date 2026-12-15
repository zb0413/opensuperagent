import { t as tr, useLocale } from "../i18n";
import { useState } from "react";
import { api, type MemoryInput, type MemoryView } from "../api";
import { safeLogError } from "../lib/safe-log";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";

const KEY_LIMIT = 120;
const TITLE_LIMIT = 200;
const CONTENT_LIMIT = 4000;

export function MemoryEditorDialog({
  open,
  memory,
  workspaceKey,
  onClose,
  onSaved,
  notify,
}: {
  open: boolean;
  memory: MemoryView | null;
  workspaceKey: string | null;
  onClose: () => void;
  onSaved: () => void;
  notify: (text: string, error?: boolean) => void;
}) {
  useLocale();
  const [key, setKey] = useState(memory?.key ?? "");
  const [title, setTitle] = useState(memory?.title ?? "");
  const [content, setContent] = useState(memory?.content ?? "");
  const [importance, setImportance] = useState(memory?.importance ?? 5);
  const [saving, setSaving] = useState(false);

  async function save() {
    if (!key.trim()) {
      notify(tr("memoryEditor.keyRequired"), true);
      return;
    }
    if (!content.trim()) {
      notify(tr("memoryEditor.contentRequired"), true);
      return;
    }
    setSaving(true);
    try {
      const input: MemoryInput = {
        key: key.trim().slice(0, KEY_LIMIT),
        title: title.trim().slice(0, TITLE_LIMIT),
        content: content.trim().slice(0, CONTENT_LIMIT),
        importance: Math.max(0, Math.min(10, Math.trunc(importance))),
        workspaceKey: memory?.workspaceKey ?? workspaceKey ?? undefined,
      };
      if (memory) await api.updateMemory(memory.id, input);
      else await api.createMemory(input);
      notify(tr(memory ? "memories.updated" : "memories.created"));
      onSaved();
      onClose();
    } catch (error) {
      safeLogError(error);
      notify(String(error), true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="memory-editor-dialog">
        <DialogHeader>
          <DialogTitle>
            {tr(memory ? "memoryEditor.editTitle" : "memoryEditor.createTitle")}
          </DialogTitle>
          <DialogDescription>{tr("memoryEditor.hint")}</DialogDescription>
        </DialogHeader>
        <div className="memory-editor-form">
          {memory && (
            <label className="field">
              <span>{tr("memoryEditor.kind")}</span>
              <input value={tr(`memories.kind.${memory.kind ?? "fact"}`)} readOnly />
            </label>
          )}
          <label className="field">
            <span>{tr("memoryEditor.key")}</span>
            <input
              value={key}
              maxLength={KEY_LIMIT}
              onChange={(event) => setKey(event.target.value)}
              spellCheck={false}
            />
            <small>
              {tr("memoryEditor.keyHint")} · {key.length}/{KEY_LIMIT}
            </small>
          </label>
          <label className="field">
            <span>{tr("memoryEditor.title")}</span>
            <input
              value={title}
              maxLength={TITLE_LIMIT}
              onChange={(event) => setTitle(event.target.value)}
            />
            <small>{title.length}/{TITLE_LIMIT}</small>
          </label>
          <label className="field">
            <span>{tr("memoryEditor.content")}</span>
            <textarea
              rows={5}
              value={content}
              maxLength={CONTENT_LIMIT}
              onChange={(event) => setContent(event.target.value)}
            />
            <small>{content.length}/{CONTENT_LIMIT}</small>
          </label>
          <label className="field memory-importance-field">
            <span>{tr("memoryEditor.importance")}</span>
            <input
              type="number"
              min={0}
              max={10}
              step={1}
              value={importance}
              onChange={(event) => setImportance(Number(event.target.value))}
            />
          </label>
        </div>
        <div className="dialog-actions">
          <Button variant="outline" onClick={onClose}>
            {tr("memoryEditor.cancel")}
          </Button>
          <Button onClick={() => void save()} disabled={saving}>
            {saving
              ? tr("memoryEditor.saving")
              : tr(memory ? "memoryEditor.saveChanges" : "memoryEditor.save")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
