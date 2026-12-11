import { useMemo } from "react";
import { t as tr } from "../../i18n";
import type { WorkspaceFileView } from "../../api";
import { CircleNotchIcon, XIcon } from "@phosphor-icons/react";
import {
  parseWorkspaceDiff,
  type DiffLine,
} from "../../lib/workspaceDiff";
import type { WorkspaceFileSelection } from "./useWorkspaceFiles";

function lineMarker(line: DiffLine): string {
  if (line.kind === "add") return "+";
  if (line.kind === "remove") return "-";
  if (line.kind === "context") return " ";
  return "";
}

export function WorkspaceFilePreview({
  selectedFile,
  fileView,
  fileLoading,
  onClose,
  showHeader = false,
  title,
}: {
  selectedFile: WorkspaceFileSelection | null;
  fileView: WorkspaceFileView | null;
  fileLoading: boolean;
  onClose?: () => void;
  showHeader?: boolean;
  title?: string;
}) {
  const parsed = useMemo(
    () =>
      fileView
        ? parseWorkspaceDiff(fileView.content, {
            path: fileView.path || selectedFile?.path || "",
            status: fileView.status ?? selectedFile?.status ?? null,
            kind: fileView.kind,
          })
        : null,
    [fileView, selectedFile],
  );

  return (
    <div className="workspace-file-preview">
      {showHeader && (
        <div className="workspace-preview-head">
          <div className="workspace-preview-title">
            <small>{title ?? tr("workspace.previewTitle")}</small>
            <strong>{fileView?.path ?? selectedFile?.path ?? ""}</strong>
          </div>
          {parsed?.isDiff && (
            <span className="workspace-diff-stats">
              <span className="add">+{parsed.additions}</span>
              <span className="remove">-{parsed.deletions}</span>
            </span>
          )}
          {selectedFile && onClose && (
            <button
              type="button"
              className="workspace-preview-close"
              onClick={onClose}
              aria-label={tr("workspace.closePreview")}
              title={tr("workspace.closePreview")}
            >
              <XIcon size={14} />
            </button>
          )}
        </div>
      )}
      <div className="aichat-file-preview">
        {!selectedFile && <p>{tr("aichat.noFileSelected")}</p>}
        {selectedFile && fileLoading && (
          <div className="aichat-empty compact">
            <CircleNotchIcon className="spin" size={20} />
          </div>
        )}
        {fileView?.message && (
          <p>
            {fileView.message === "missing"
              ? tr("aichat.fileMissing")
              : tr("aichat.workspaceError")}
          </p>
        )}
        {parsed && !parsed.isDiff && (
          <div className="workspace-diff-lines plain">
            {parsed.lines.map((line, index) => (
              <div className="workspace-diff-line context" key={index}>
                <span className="workspace-line-number">{line.oldLine ?? ""}</span>
                <span className="workspace-line-number">{line.newLine ?? ""}</span>
                <code>{line.text}</code>
              </div>
            ))}
          </div>
        )}
        {parsed?.isDiff && (
          <div className="workspace-diff-lines">
            {parsed.lines.map((line, index) => (
              <div
                className={`workspace-diff-line ${line.kind}`}
                key={`${line.kind}-${index}`}
              >
                {line.kind === "meta" || line.kind === "hunk" ? (
                  <code className="workspace-line-full">{line.text}</code>
                ) : (
                  <>
                    <span className="workspace-line-number">{line.oldLine ?? ""}</span>
                    <span className="workspace-line-number">{line.newLine ?? ""}</span>
                    <span className="workspace-line-marker">
                      {lineMarker(line)}
                    </span>
                    <code>{line.text}</code>
                  </>
                )}
              </div>
            ))}
          </div>
        )}
        {fileView?.truncated && <p>{tr("aichat.truncated")}</p>}
      </div>
    </div>
  );
}
