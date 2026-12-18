import { t as tr } from "../../i18n";
import type {
  WorkspaceArtifactView,
  WorkspaceChangeView,
  WorkspaceTreeNode,
  WorkspaceTreeView,
} from "../../api";
import {
  CaretRightIcon,
  CircleNotchIcon,
  FileTextIcon,
  FolderIcon,
  WarningCircleIcon,
} from "@phosphor-icons/react";
import type { WorkspaceFileSelection, WorkspaceTab } from "./useWorkspaceFiles";

function WorkspaceTreeNodes({
  nodes,
  depth,
  selectedFile,
  onOpenFile,
}: {
  nodes: WorkspaceTreeNode[];
  depth: number;
  selectedFile: WorkspaceFileSelection | null;
  onOpenFile: (selection: WorkspaceFileSelection) => void;
}) {
  return (
    <div className={depth ? "aichat-tree-nested" : undefined}>
      {nodes.map((node) => {
        const indent = 6 + depth * 14;
        if (node.type === "dir") {
          return (
            <details className="aichat-tree-branch" key={node.path} open>
              <summary className="aichat-tree-folder" style={{ paddingLeft: indent }}>
                <CaretRightIcon size={12} aria-hidden="true" />
                <FolderIcon size={17} />
                <span>{node.name}</span>
              </summary>
              <WorkspaceTreeNodes
                nodes={node.children}
                depth={depth + 1}
                selectedFile={selectedFile}
                onOpenFile={onOpenFile}
              />
            </details>
          );
        }
        const selected =
          selectedFile?.path === node.path && selectedFile?.kind === "artifact";
        return (
          <button
            key={node.path}
            type="button"
            className={`aichat-file aichat-tree-file${selected ? " selected" : ""}`}
            style={{ paddingLeft: indent + 16 }}
            aria-pressed={selected}
            title={node.path}
            onClick={() =>
              onOpenFile({ path: node.path, kind: "artifact", status: null })
            }
          >
            <FileTextIcon size={16} />
            <span className="aichat-file-path">{node.name}</span>
          </button>
        );
      })}
    </div>
  );
}

export function WorkspaceFileList({
  files,
  tree = null,
  tab,
  selectedFile,
  loading,
  refreshing = false,
  hint,
  onTabChange,
  onOpenFile,
  showHeader = false,
  title,
}: {
  files: (WorkspaceChangeView | WorkspaceArtifactView)[];
  tree?: WorkspaceTreeView | null;
  tab: WorkspaceTab;
  selectedFile: WorkspaceFileSelection | null;
  loading: boolean;
  refreshing?: boolean;
  hint: string;
  onTabChange: (tab: WorkspaceTab) => void;
  onOpenFile: (selection: WorkspaceFileSelection) => void;
  showHeader?: boolean;
  title?: string;
}) {
  return (
    <>
      {showHeader && (
        <div className="aichat-panel-head">
          <span>{title ?? tr(tab === "changes" ? "aichat.changes" : "aichat.artifacts")}</span>
          <span className="aichat-panel-head-icons">
            {refreshing && (
              <CircleNotchIcon
                className="spin workspace-refresh-icon"
                size={14}
                aria-label={tr("aichat.loadingWorkspace")}
              />
            )}
            <FileTextIcon size={16} />
          </span>
        </div>
      )}
      <div className="aichat-tabs">
        <button
          className={tab === "changes" ? "active" : ""}
          onClick={() => onTabChange("changes")}
          type="button"
        >
          {tr("aichat.changes")}
        </button>
        <button
          className={tab === "artifacts" ? "active" : ""}
          onClick={() => onTabChange("artifacts")}
          type="button"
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
      <div className="aichat-file-list workspace-file-list">
        {loading && (
          <div className="aichat-empty compact">
            <CircleNotchIcon className="spin" size={20} />
            <p>{tr("aichat.loadingWorkspace")}</p>
          </div>
        )}
        {tab === "artifacts" ? (
          <>
            {!loading && !tree?.roots.length && (
              <div className="aichat-empty compact">
                {refreshing ? (
                  <CircleNotchIcon className="spin" size={18} />
                ) : (
                  <p>{tr("aichat.noWorkspaceFiles")}</p>
                )}
              </div>
            )}
            {!!tree?.roots.length && (
              <div className="aichat-workspace-tree">
                <WorkspaceTreeNodes
                  nodes={tree.roots}
                  depth={0}
                  selectedFile={selectedFile}
                  onOpenFile={onOpenFile}
                />
              </div>
            )}
          </>
        ) : (
          <>
            {!loading && !files.length && (
              <div className="aichat-empty compact">
                {refreshing ? (
                  <CircleNotchIcon className="spin" size={18} />
                ) : (
                  <p>{tr("aichat.noChanges")}</p>
                )}
              </div>
            )}
            {files.map((file) => {
              const status = "status" in file ? file.status : null;
              const size = "size" in file ? file.size : null;
              const kind = "change" as const;
              const selected =
                selectedFile?.path === file.path && selectedFile?.kind === kind;
              return (
                <button
                  key={`${kind}:${file.path}`}
                  type="button"
                  className={`aichat-file${selected ? " selected" : ""}`}
                  aria-pressed={selected}
                  onClick={() =>
                    onOpenFile({
                      path: file.path,
                      kind,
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
          </>
        )}
      </div>
    </>
  );
}
