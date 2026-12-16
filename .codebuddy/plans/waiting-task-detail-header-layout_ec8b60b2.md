---
name: waiting-task-detail-header-layout
overview: "调整 #waitingTasks 任务详情头部：任务描述超长以省略号截断，任务状态与操作按钮移到 TASK DETAILS 标题行右侧。"
todos:
  - id: restructure-detail-header
    content: 重构 WaitingTasksPage 详情头部：眉题行右侧放状态与按钮，描述下移并加 title
    status: completed
  - id: adjust-header-styles
    content: 调整 styles.css 头部纵向布局、按钮单行靠右与描述省略号样式
    status: completed
    dependencies:
      - restructure-detail-header
  - id: verify-build
    content: 运行前端 lint 与 build，确认无类型及构建错误
    status: completed
    dependencies:
      - adjust-header-styles
---

## 产品概述

调整待处理任务页（`#waitingTasks`）任务详情头部的排版：任务目标/描述超长时以省略号显示，任务状态与操作按钮靠右对齐到 TASK DETAILS 眉题行，避免长文本把按钮挤到换行。

## 核心功能

- 详情头部的任务描述（`selected.objective`）设置最大显示宽度，超出部分以 `...` 截断，鼠标悬停可通过原生提示查看完整内容。
- 任务状态（`Status`）与操作按钮（转交、打开任务）与 `TASK DETAILS` 眉题位于同一行并靠右显示，不再与长描述互相挤压或换行堆叠。
- 各响应式断点（1180 / 980 / 900px）下头部布局保持正常，不溢出。

## Tech Stack Selection

沿用现有工程栈：React 19 + TypeScript + Vite + Tailwind CSS 4，无新增依赖。复用已导入的 `Status`、`Button` 及 `@phosphor-icons/react` 图标。

## Implementation Approach

在 `WaitingTasksPage.tsx` 的详情头部重构 DOM 结构，并在 `styles.css` 中新增 scoped 样式配合，不改动公共组件接口。

- **结构拆分**：将原 `<div>`（同时含 `<small>` 眉题与 `<h2>` 描述）拆为两层——外层 `.waiting-detail-head` 纵向排列；内层 `.waiting-detail-head-row` 横向排列，左侧 `<small>` 眉题、右侧 `.aichat-thread-actions`；`<h2>` 作为第二行置于眉题行下方。
- **截断策略**：CSS 三段式 `overflow:hidden; text-overflow:ellipsis; white-space:nowrap` 实现单行省略号；需保证父级 `min-width:0` 且头部改为纵向/块级布局，让 `<h2>` 宽度受容器约束。给 `<h2>` 增加 `title={selected?.objective}` 提供全文提示。
- **按钮不换行**：把 `.waiting-detail .aichat-thread-actions` 从 `flex-wrap:wrap` 改为 `nowrap` 并加 `flex-shrink:0`，确保状态与按钮稳定靠右单行显示。
- **权衡**：采用 CSS 原生单行省略（复杂度 O(1)、无 JS 测量），相比多行 `line-clamp` 更契合“标题行 + 描述行”的两行结构；`title` 提示零成本补足被截断信息。影响面仅限详情头部，不改变问答正文中的 `detailMeta` 位置。

## Implementation Notes

- 复用已存在的 i18n 键 `waiting.detailEyebrow`、`waiting.handoff`、`aichat.openTask`、`waiting.selectTask`，无需新增翻译。
- `h2` 的 `title` 仅在 `selected` 存在时传入完整 objective，未选中时回退文案不加提示。
- 响应式：900px 单列布局下中部面板为整宽，头部按钮不换行不会溢出；1180/980px 中间列为 `1fr`，眉题行有足够宽度容纳 Status + 两按钮。
- 验证：`npm --prefix frontend run lint` 与 `npm --prefix frontend run build`；当前 lint 的 4 条既有 warning 不在本次改动文件，需确认无新增错误。

## Architecture Design

改动限定在展示层：页面组件负责头部 DOM 结构，样式表负责布局与截断，不触及数据层、`useWorkspaceFiles` 或预览弹窗逻辑。组件复用链 `App.tsx` / `TasksPage.tsx` 通过 `<WaitingTasksPage embedded>` 自动生效，无需修改调用方。

## Directory Structure

```
frontend/src/
├── pages/
│   └── WaitingTasksPage.tsx  # [MODIFY] 详情头部（约 448-466 行）重构：新增 .waiting-detail-head 外层与 .waiting-detail-head-row 眉题行；把 aichat-thread-actions 移入眉题行右侧；h2 下移为第二行并加 title 全文提示。
└── styles.css                # [MODIFY] .waiting-details .aichat-thread-head 改为纵向拉伸；新增 .waiting-detail-head / .waiting-detail-head-row 布局样式；.waiting-detail .aichat-thread-actions 改 nowrap + flex-shrink:0；新增 h2 单行省略号样式（overflow/text-overflow/white-space + min-width:0）。
```