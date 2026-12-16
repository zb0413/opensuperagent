---
name: waiting-tasks-layout-refactor
overview: 调整待处理任务页（#waitingTasks）三栏布局：中间仅保留确认问答与回复输入，文件变更列表移到右侧，文件预览改为点击文件后弹出的对话框展示。
todos:
  - id: refactor-waiting-page
    content: 重构 WaitingTasksPage：中间移除文件列表、右侧换为文件列表并新增预览弹窗
    status: completed
  - id: adjust-styles
    content: 调整 styles.css 三栏列宽、文件列表规则与预览弹窗样式及响应式断点
    status: completed
    dependencies:
      - refactor-waiting-page
  - id: verify-build
    content: 运行 npm run build 与 lint，确认类型检查与构建通过
    status: completed
    dependencies:
      - adjust-styles
---

## 产品概述

待处理任务页（`#waitingTasks`）采用三栏工作区：左侧任务队列、中间当前任务的确认与回复区、右侧工作区文件。本次调整重新分配各栏内容，并将文件预览由常驻面板改为按需弹窗。

## 核心功能

- 中间栏只保留用户确认内容与回复输入区：包括 Agent 的提问/通知、回答表单、确认按钮及会话时间线；不再展示文件变更列表。
- 右侧栏改为展示文件变更列表，保留「变更 / 产物」标签页、提示、加载态与空态。
- 点击右侧文件项时以弹出窗口展示该文件或 Diff 预览，可关闭；切换任务时预览不残留。

## 技术栈

沿用现有工程栈：React 19 + TypeScript + Vite + Tailwind CSS 4 + radix-ui（`Dialog`）+ `@phosphor-icons/react`。不引入新依赖。

## 实现思路

在 `WaitingTasksPage.tsx` 内完成，不新增组件文件：复用已导入的 `Dialog` 系列组件与 `useWorkspaceFiles`，新增一个局部 `previewOpen` 状态控制预览弹窗；用包装函数 `openPreview(selection)` 同时调用 `workspace.openFile(selection)` 与 `setPreviewOpen(true)`；弹窗关闭时调用 `workspace.closeFile()` 并复位状态。中间栏删除 `WorkspaceFileList`，右侧 `waiting-files` 面板内放入 `WorkspaceFileList`（`onOpenFile={openPreview}`），把 `WorkspaceFilePreview` 移入新增的预览 `Dialog`。

## 关键决策与权衡

- **保持公共组件接口稳定**：`useWorkspaceFiles`、`WorkspaceFileList`、`WorkspaceFilePreview` 还被 `AiChatWorkspace.tsx` 复用，故不改动其 props/返回值，将影响面限制在单页，降低回归风险。
- **弹窗开关条件**：`open={previewOpen && !!workspace.selectedFile}`，配合任务切换时复位，保证无陈旧内容；关闭走 `onOpenChange`，统一在 `closePreview()` 中清理。
- **无障碍**：弹窗内提供 `DialogTitle`（可用 sr-only 或可见标题）避免 radix 缺失标题告警；`DialogContent` 设置 `showCloseButton={false}`，复用 `WorkspaceFilePreview` 自带头部（路径、diff 统计、关闭按钮），避免双关闭按钮。
- **国际化**：复用已有键 `waiting.previewTitle`、`waiting.filesTitle`、`workspace.closePreview`，无需新增翻译。

## 实现注意事项

- 任务切换按钮的 `onClick`（约第 382 行）已重置 `draft`/`answers`/`detailsOpen`，需在此处一并 `setPreviewOpen(false)` 并调用 `workspace.closeFile()`，防止上一任务的弹窗与选中文件残留。
- 右侧文件列表的 `onOpenFile` 必须指向包装函数 `openPreview`，而非直接的 `workspace.openFile`，否则点击文件不会打开弹窗。
- 切换标签页（`workspace.switchTab`）会清空 `selectedFile`，弹窗会因条件自动关闭，无需额外处理。
- 性能：不新增网络请求；`useWorkspaceFiles` 已用 `snapshotReq`/`fileReq` 做竞态保护，沿用即可。无新增日志；错误提示继续走 `notify`。
- 兼容性：`App.tsx`、`TasksPage.tsx` 均以 `<WaitingTasksPage embedded>` 复用本组件，改动自动生效，无需修改调用方。

## 目录结构

```
frontend/src/
├── pages/
│   └── WaitingTasksPage.tsx  # [MODIFY] 中间栏移除 WorkspaceFileList；右侧 waiting-files 面板改放 WorkspaceFileList 并接 openPreview；新增 previewOpen 状态、openPreview/closePreview；新增预览 Dialog 包裹 WorkspaceFilePreview；任务切换处复位预览状态。
└── styles.css                # [MODIFY] 调整 .waiting-layout 列宽（中间变窄、右侧容纳文件列表）；将 .waiting-middle .aichat-file-list 规则迁移为 .waiting-files 下的文件列表规则；移除/替换 .waiting-preview .workspace-file-preview 常驻样式；新增 .waiting-preview-dialog 宽高与 padding 样式；同步 1180/980/900px 响应式断点。
```

## 关键代码结构

新增的弹窗控制接口（仅签名，实现在 `WaitingTasksPage.tsx` 内）：

```ts
const [previewOpen, setPreviewOpen] = useState(false);
function openPreview(selection: WorkspaceFileSelection): void;
function closePreview(): void;
```

`WorkspaceFileSelection` 类型由 `useWorkspaceFiles.ts` 导出，直接复用。