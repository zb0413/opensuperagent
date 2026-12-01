import { t as tr, useLocale } from "../i18n";
import { useEffect, useRef, useState } from "react";
import {
  api,
  type WorkspaceChangeView,
  type WorkspaceArtifactView,
  type WorkspaceFileView,
  type WorkspaceSnapshot,
} from "../api";
import {
  CircleNotchIcon,
  FileTextIcon,
  WarningCircleIcon,
} from "@phosphor-icons/react";

interface FileSelection {
  path: string;
  kind: "change" | "artifact";
  status: string | null;
}

function messageFor(code: string | null): string {
  const keys: Record<string, string> = {
    "not-git": "aichat.notGit",
    missing: "aichat.missingWorkspace",
    "git-error": "aichat.gitError",
    "out-of-scope": "aichat.pathError",
  };
  return code ? tr(keys[code] ?? "aichat.workspaceError") : "";
}

export function AiChatWorkspace({
  taskId,
  tasksStamp,
  notify,
}: {
  taskId: string | null;
  tasksStamp: string;
  notify: (text: string, error?: boolean) => void;
}) {
  useLocale();
  const [snapshot, setSnapshot] = useState<WorkspaceSnapshot | null>(null);
  const [loadedSnapshotKey, setLoadedSnapshotKey] = useState("");
  const [tab, setTab] = useState<"changes" | "artifacts">("changes");
  const [selectedFile, setSelectedFile] = useState<FileSelection | null>(null);
  const [fileView, setFileView] = useState<WorkspaceFileView | null>(null);
  const [fileLoading, setFileLoading] = useState(false);
  const snapshotReq = useRef(0);
  const fileReq = useRef(0);

  const snapshotKey = `${taskId ?? ""}:${tasksStamp}`;
  const loading = !!taskId && loadedSnapshotKey !== snapshotKey;

  useEffect(() => {
    if (!taskId) return;
    const id = ++snapshotReq.current;
    api
      .workspaceSnapshot(taskId)
      .then((result) => {
        if (snapshotReq.current === id) setSnapshot(result);
      })
      .catch((error: unknown) => {
        console.error(error);
        if (snapshotReq.current === id) notify(tr("aichat.workspaceError"), true);
      })
      .finally(() => {
        if (snapshotReq.current === id) setLoadedSnapshotKey(snapshotKey);
      });
  }, [taskId, snapshotKey, notify]);

  useEffect(() => {
    if (!taskId || !selectedFile) return;
    const id = ++fileReq.current;
    api
      .workspaceFile(
        taskId,
        selectedFile.path,
        selectedFile.kind,
        selectedFile.status,
      )
      .then((result) => {
        if (fileReq.current === id) setFileView(result);
      })
      .catch((error: unknown) => {
        console.error(error);
        if (fileReq.current === id) notify(tr("aichat.workspaceError"), true);
      })
      .finally(() => {
        if (fileReq.current === id) setFileLoading(false);
      });
  }, [taskId, selectedFile, notify]);

  const activeSnapshot = snapshot?.taskId === taskId ? snapshot : null;
  const files: (WorkspaceChangeView | WorkspaceArtifactView)[] =
    tab === "changes"
      ? (activeSnapshot?.changes ?? [])
      : (activeSnapshot?.artifacts ?? []);
  const hint = activeSnapshot?.message ? messageFor(activeSnapshot.message) : "";
  const visibleFile =
    fileView?.path === selectedFile?.path &&
    fileView?.kind === selectedFile?.kind
      ? fileView
      : null;
  const switchTab = (next: "changes" | "artifacts") => {
    setTab(next);
    setSelectedFile(null);
    setFileView(null);
    setFileLoading(false);
  };
  const openFile = (selection: FileSelection) => {
    setSelectedFile(selection);
    setFileView(null);
    setFileLoading(true);
  };

  return (
    <aside className="aichat-panel aichat-results">
      <div className="aichat-panel-head">
        <span>{tr("aichat.changes")}</span>
        <FileTextIcon size={16} />
      </div>
      <div className="aichat-tabs">
        <button
          className={tab === "changes" ? "active" : ""}
          onClick={() => switchTab("changes")}
        >
          {tr("aichat.changes")}
        </button>
        <button
          className={tab === "artifacts" ? "active" : ""}
          onClick={() => switchTab("artifacts")}
        >
          {tr("aichat.artifacts")}
        </button>
      </div>
      {hint && (
        <div className="aichat-notice">
          <WarningCircleIcon size={15} />
          {hint}
        </div>
      )}
      <div className="aichat-file-list">
        {loading && (
          <div className="aichat-empty compact">
            <CircleNotchIcon className="spin" size={20} />
            <p>{tr("aichat.loadingWorkspace")}</p>
          </div>
        )}
        {!loading && !files.length && (
          <div className="aichat-empty compact">
            <p>
              {tr(tab === "changes" ? "aichat.noChanges" : "aichat.noArtifacts")}
            </p>
          </div>
        )}
        {files.map((file) => {
          const status = "status" in file ? file.status : null;
          const size = "size" in file ? file.size : null;
          return (
            <button
              key={file.path}
              className={`aichat-file${selectedFile?.path === file.path ? " selected" : ""}`}
              onClick={() =>
                openFile({
                  path: file.path,
                  kind: tab === "changes" ? "change" : "artifact",
                  status: typeof status === "string" ? status : null,
                })
              }
            >
              <FileTextIcon size={17} />
              <span className="aichat-file-path">
                {"displayPath" in file ? file.displayPath : file.path}
              </span>
              {size !== null && (
                <small>{tr("aichat.size", { v0: size })}</small>
              )}
              {typeof status === "string" && status && (
                <small className="aichat-file-status">{status}</small>
              )}
            </button>
          );
        })}
      </div>
      <div className="aichat-file-preview">
        {!selectedFile && <p>{tr("aichat.noFileSelected")}</p>}
        {selectedFile && fileLoading && (
          <div className="aichat-empty compact">
            <CircleNotchIcon className="spin" size={20} />
          </div>
        )}
        {selectedFile && visibleFile?.message === "missing" && (
          <p>{tr("aichat.fileMissing")}</p>
        )}
        {selectedFile && visibleFile && !visibleFile.message && (
          <>
            <pre>{visibleFile.content}</pre>
            {visibleFile.truncated && <p>{tr("aichat.truncated")}</p>}
          </>
        )}
      </div>
    </aside>
  );
}
