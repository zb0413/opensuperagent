import { FolderIcon } from "@phosphor-icons/react";
import { t as tr, useLocale } from "../i18n";
import type { MemoryWorkspaceView } from "../api";
import { SectionTitle } from "./shared";

function shortLabel(workspaceKey: string): string {
  const parts = workspaceKey.split("/").filter(Boolean);
  const label = parts.at(-1) ?? workspaceKey;
  return label.length > 26 ? `${label.slice(0, 23)}…` : label;
}

export function MemoryWorkspaceSidebar({
  workspaces,
  selectedWorkspaceKey,
  onSelect,
  loading,
}: {
  workspaces: MemoryWorkspaceView[];
  selectedWorkspaceKey: string | null;
  onSelect: (workspaceKey: string) => void;
  loading: boolean;
}) {
  useLocale();
  return (
    <aside className="panel memory-workspace-panel">
      <SectionTitle
        title={tr("memories.workspacesTitle")}
        meta={String(workspaces.length)}
      />
      {workspaces.length ? (
        <div className="memory-workspace-list">
          {workspaces.map((workspace) => {
            const active = workspace.workspaceKey === selectedWorkspaceKey;
            return (
              <button
                key={workspace.workspaceKey}
                type="button"
                className={`memory-workspace-item${active ? " active" : ""}`}
                aria-pressed={active}
                title={workspace.workspaceKey}
                onClick={() => onSelect(workspace.workspaceKey)}
              >
                <FolderIcon size={16} />
                <span className="memory-workspace-name">
                  {shortLabel(workspace.workspaceKey)}
                </span>
                <span className="memory-workspace-count">{workspace.count}</span>
              </button>
            );
          })}
        </div>
      ) : (
        <div className="memory-workspace-empty">
          <FolderIcon size={22} />
          <b>{tr("memories.workspacesEmpty")}</b>
          <span>{loading ? tr("memories.workspacesLoading") : tr("memories.workspacesHint")}</span>
        </div>
      )}
    </aside>
  );
}
