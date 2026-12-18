import { useEffect, useRef, useState } from "react";
import { t as tr, useLocale } from "../../i18n";
import {
  api,
  type WorkspaceArtifactView,
  type WorkspaceChangeView,
  type WorkspaceFileView,
  type WorkspaceSnapshot,
  type WorkspaceTreeView,
} from "../../api";

export type WorkspaceTab = "changes" | "artifacts";

export interface WorkspaceFileSelection {
  path: string;
  kind: "change" | "artifact";
  status: string | null;
}

interface WorkspaceSession {
  taskId: string | null;
  tab: WorkspaceTab;
  selectedFile: WorkspaceFileSelection | null;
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

export function useWorkspaceFiles({
  taskId,
  tasksStamp,
  notify,
  defaultTab = "changes",
  silentRefresh = false,
}: {
  taskId: string | null;
  tasksStamp: string;
  notify: (text: string, error?: boolean) => void;
  defaultTab?: WorkspaceTab;
  silentRefresh?: boolean;
}) {
  useLocale();
  const [snapshot, setSnapshot] = useState<WorkspaceSnapshot | null>(null);
  const [tree, setTree] = useState<WorkspaceTreeView | null>(null);
  const [loadedSnapshotKey, setLoadedSnapshotKey] = useState("");
  const [refreshingKey, setRefreshingKey] = useState("");
  const [session, setSession] = useState<WorkspaceSession>(() => ({
    taskId,
    tab: defaultTab,
    selectedFile: null,
  }));
  const [fileView, setFileView] = useState<WorkspaceFileView | null>(null);
  const [fileLoading, setFileLoading] = useState(false);
  const snapshotReq = useRef(0);
  const fileReq = useRef(0);

  const currentSession =
    session.taskId === taskId
      ? session
      : { taskId, tab: defaultTab, selectedFile: null };
  const { tab, selectedFile } = currentSession;
  const snapshotKey = silentRefresh
    ? (taskId ?? "")
    : `${taskId ?? ""}:${tasksStamp}`;
  const pendingSnapshot = !!taskId && loadedSnapshotKey !== snapshotKey;
  const loading = !silentRefresh && pendingSnapshot;
  const refreshing =
    silentRefresh &&
    !!taskId &&
    (pendingSnapshot || refreshingKey === snapshotKey);

  useEffect(() => {
    if (!taskId) return;
    const id = ++snapshotReq.current;
    api
      .workspaceSnapshot(taskId)
      .then((result) => {
        if (snapshotReq.current === id) setSnapshot(result);
      })
      .catch(() => {
        if (snapshotReq.current === id) notify(tr("aichat.workspaceError"), true);
      })
      .finally(() => {
        if (snapshotReq.current === id) setLoadedSnapshotKey(snapshotKey);
      });
    api
      .workspaceTree(taskId)
      .then((result) => {
        if (snapshotReq.current === id) setTree(result);
      })
      .catch(() => {
        // Snapshot request already reports workspace errors to the user.
      });
  }, [taskId, snapshotKey, notify]);

  useEffect(() => {
    if (!silentRefresh || !taskId) return;
    let disposed = false;
    const timer = setInterval(() => {
      const id = ++snapshotReq.current;
      setRefreshingKey(snapshotKey);
      api
        .workspaceSnapshot(taskId)
        .then((result) => {
          if (!disposed && snapshotReq.current === id) setSnapshot(result);
        })
        .catch(() => {
          // Silent background refresh: avoid repeated error toasts.
        })
        .finally(() => {
          if (!disposed && snapshotReq.current === id) setRefreshingKey("");
        });
      api
        .workspaceTree(taskId)
        .then((result) => {
          if (!disposed && snapshotReq.current === id) setTree(result);
        })
        .catch(() => {
          // Silent background refresh: avoid repeated error toasts.
        });
    }, 4000);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [taskId, snapshotKey, silentRefresh]);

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
      .catch(() => {
        if (fileReq.current === id) notify(tr("aichat.workspaceError"), true);
      })
      .finally(() => {
        if (fileReq.current === id) setFileLoading(false);
      });
  }, [taskId, selectedFile, notify]);

  const activeSnapshot = snapshot?.taskId === taskId ? snapshot : null;
  const activeTree = tree?.taskId === taskId ? tree : null;
  const files: (WorkspaceChangeView | WorkspaceArtifactView)[] =
    tab === "changes"
      ? (activeSnapshot?.changes ?? [])
      : (activeSnapshot?.artifacts ?? []);
  const hint =
    tab === "changes"
      ? activeSnapshot?.message
        ? messageFor(activeSnapshot.message)
        : ""
      : activeTree?.message
        ? messageFor(activeTree.message)
        : activeTree?.truncated
          ? tr("aichat.treeTruncated")
          : "";
  const visibleFile =
    fileView?.taskId === taskId &&
    fileView.path === selectedFile?.path &&
    fileView.kind === selectedFile?.kind
      ? fileView
      : null;

  const switchTab = (next: WorkspaceTab) => {
    setSession({ taskId, tab: next, selectedFile: null });
    setFileView(null);
    setFileLoading(false);
  };
  const openFile = (selection: WorkspaceFileSelection) => {
    setSession({ taskId, tab, selectedFile: selection });
    setFileView(null);
    setFileLoading(true);
  };
  const closeFile = () => {
    setSession({ taskId, tab, selectedFile: null });
    setFileView(null);
    setFileLoading(false);
  };

  return {
    snapshot: activeSnapshot,
    files,
    tree: activeTree,
    tab,
    hint,
    loading,
    refreshing,
    selectedFile,
    fileView: visibleFile,
    fileLoading,
    switchTab,
    openFile,
    closeFile,
  };
}

export type WorkspaceFilesState = ReturnType<typeof useWorkspaceFiles>;
