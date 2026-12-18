import { t as tr, useLocale } from "../i18n";
import {
  useWorkspaceFiles,
  type WorkspaceTab,
} from "./workspace/useWorkspaceFiles";
import { WorkspaceFileList } from "./workspace/WorkspaceFileList";
import { WorkspaceFilePreview } from "./workspace/WorkspaceFilePreview";

export function AiChatWorkspace({
  taskId,
  tasksStamp,
  notify,
  defaultTab = "changes",
}: {
  taskId: string | null;
  tasksStamp: string;
  notify: (text: string, error?: boolean) => void;
  defaultTab?: WorkspaceTab;
}) {
  useLocale();
  const workspace = useWorkspaceFiles({
    taskId,
    tasksStamp,
    notify,
    defaultTab,
  });

  return (
    <aside className="aichat-panel aichat-results">
      <WorkspaceFileList
        files={workspace.files}
        tree={workspace.tree}
        tab={workspace.tab}
        selectedFile={workspace.selectedFile}
        loading={workspace.loading}
        hint={workspace.hint}
        onTabChange={workspace.switchTab}
        onOpenFile={workspace.openFile}
        showHeader
        title={tr(workspace.tab === "changes" ? "aichat.changes" : "aichat.artifacts")}
      />
      <WorkspaceFilePreview
        selectedFile={workspace.selectedFile}
        fileView={workspace.fileView}
        fileLoading={workspace.fileLoading}
      />
    </aside>
  );
}
