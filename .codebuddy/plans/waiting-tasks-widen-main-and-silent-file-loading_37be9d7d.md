---
name: waiting-tasks-widen-main-and-silent-file-loading
overview: "调整 #waitingTasks 页面：加宽中间主显示区、收窄右侧文件变更区；让文件变更区脱离全局 overview 刷新并改为静默后台刷新（保留旧列表、不再闪烁 spinner），同时不影响 AiChatWorkspace 的既有行为。"
todos:
  - id: adjust-layout-columns
    content: 调整 styles.css 三栏列宽与 1180/980px 断点，加宽主区收窄文件区
    status: completed
  - id: add-silent-refresh-hook
    content: 扩展 useWorkspaceFiles 支持 silentRefresh 与 refreshing，脱离全局刷新并静默轮询
    status: completed
  - id: wire-silent-file-list
    content: WorkspaceFileList 增加 refreshing 轻提示，WaitingTasksPage 接入静默刷新
    status: completed
    dependencies:
      - add-silent-refresh-hook
  - id: verify-frontend-build
    content: 运行前端 lint 与 build，确认无新增错误
    status: completed
    dependencies:
      - adjust-layout-columns
      - wire-silent-file-list
---

## 产品概述

在现有待处理任务页（`#waitingTasks`）三栏工作区上做体验优化：让中间主显示区更宽敞、右侧文件变更区更紧凑，并让文件变更列表在更新时保持静默，不再因全局轮询而闪烁加载动画。

## 核心功能

- 三栏比例调整：中间主显示区（提问/确认/回复）加宽，右侧文件变更区收窄，左侧任务队列宽度保持或略收，整体仍保持单屏工作区。
- 文件变更区静默加载：切换任务或后台刷新时保留已显示的文件列表，仅用头部轻量指示器提示刷新状态，不再用整块 spinner 覆盖列表。
- 脱离全局刷新：文件变更区不再随应用每 5 秒的 overview 全局刷新（及 SSE 事件）重新拉取并显示 loading；改为自身独立的静默定时刷新，与中间区现有的 4 秒流程轮询节奏一致。
- 保持既有交互：发送回复、提交答案、确认转交、提交 handoff 后的 `refresh()` 保留，用于更新任务队列状态，不属于文件区刷新范畴。
- 兼容性：AI 聊天页复用的同一套文件列表与 hook 维持原有加载表现，不受本次改动影响。

## 范围边界

仅调整布局列宽、文件区加载/刷新机制及轻量状态提示；不改动接口、数据结构、国际化文案与后端逻辑。

## Tech Stack Selection

沿用现有前端技术栈：React 19 + TypeScript + Vite + Tailwind CSS 4 + `@phosphor-icons/react`。不新增依赖、不新增组件文件。

## Implementation Approach

采用“可选参数 opt-in + 展示层局部改造”策略，把影响面限制在 `#waitingTasks`：

1. 布局：直接修改 `styles.css` 中 `.waiting-layout` 的 `grid-template-columns` 及各响应式断点，提高中间列占比、压缩右侧列。
2. 数据刷新：为公共 hook `useWorkspaceFiles` 增加可选开关 `silentRefresh`（默认 `false`，保证 `AiChatWorkspace` 行为不变）。开启后：

- `snapshotKey` 不再拼接 `tasksStamp`（即忽略 `data.generatedAt`），从而与全局 overview 刷新解耦，不再因全局刷新触发重新加载与 spinner；
- 内部用定时器（约 4s，与中间区 `api.flow` 轮询一致）调用 `api.workspaceSnapshot` 静默刷新，沿用现有 `snapshotReq` 请求序号做竞态保护；
- 全量 `loading` 在静默模式下恒为 `false`，另返回 `refreshing` 状态表示后台刷新中。

3. 展示：`WorkspaceFileList` 增加可选 `refreshing` 属性，仅在面板头部以小型旋转图标提示；文件列表始终保留可见，空态时以轻量图标代替“无变更”文案，避免误报空列表。
4. 页面接线：`WaitingTasksPage` 以 `silentRefresh: true` 调用 hook，并把 `refreshing` 传入文件列表；保留所有任务动作里的 `await refresh()`。

### 关键决策与权衡

- **不修改公共接口签名语义**：只新增可选参数，既有调用方零改动，避免上一轮计划中明确的“保持公共组件接口稳定”决策被破坏。
- **静默刷新而非完全取消刷新**：文件区仍需感知运行中任务产生的文件变化，采用本地静默轮询兼顾实时性与体验；相比依赖全局刷新，减少无关 overview 请求。
- **复杂度与性能**：文件区刷新为 O(1) 次单请求、无额外遍历；通过请求序号忽略过期响应，避免竞态造成的列表跳变；定时器在 `taskId`/卸载时清理，无泄漏。
- **日志与错误**：静默刷新失败不弹 toast（避免每 4 秒刷屏），仅首次加载失败沿用 `aichat.workspaceError` 提示；不新增日志。

## Implementation Notes

- `snapshotKey` 在静默模式仅由 `taskId` 决定，全局 `data.generatedAt` 变化不会再触发 effect 重跑；但首屏/切换任务仍需触发一次加载。
- `activeSnapshot = snapshot?.taskId === taskId ? snapshot : null` 的守卫要保留，防止切任务瞬间展示上一任务文件。
- 定时器回调重新拉取时只 `setSnapshot`，不得触碰 `loadedSnapshotKey` 或 `loading`，否则 spinner 会再次出现。
- 复用 `spin` 动画类；头部轻量图标与标题同行，不挤压“变更/产物”标签页。
- 已存在未提交改动（上一轮布局与头部调整计划），本次在其之上增量修改，禁止回退或覆盖。
- 验证命令：`npm --prefix frontend run lint`、`npm --prefix frontend run build`；已知 4 条既有 lint warning 不在本次改动文件，确认无新增错误即可。

## Architecture Design

改动限定在展示层与数据 hook 的可选分支，不引入新架构。数据链路：页面以静默模式调用 hook → hook 独立定时拉取 snapshot 并暴露 `refreshing` → 页面将该状态传入文件列表 → 列表保留内容并显示轻量指示。组件复用链 `App.tsx` / `TasksPage.tsx` 通过 `<WaitingTasksPage embedded>` 自动生效，无需修改调用方。

## Directory Structure

```
frontend/src/
├── pages/
│   └── WaitingTasksPage.tsx          # [MODIFY] useWorkspaceFiles 调用增加 silentRefresh:true；WorkspaceFileList 传入 refreshing={workspace.refreshing}；保留动作中的 refresh()。
├── components/workspace/
│   ├── useWorkspaceFiles.ts          # [MODIFY] 新增可选 silentRefresh 参数与 refreshing 状态；静默模式 snapshotKey 忽略 tasksStamp、内部定时静默刷新、竞态保护与定时器清理；返回 refreshing。
│   └── WorkspaceFileList.tsx         # [MODIFY] 新增可选 refreshing 属性；头部以小型 spin 图标提示后台刷新；刷新中且无文件时避免误显示空态文案。
└── styles.css                        # [MODIFY] .waiting-layout 主列加宽、文件列收窄；同步 1180/980px 断点；新增头部轻量刷新图标的间距/颜色样式。
```