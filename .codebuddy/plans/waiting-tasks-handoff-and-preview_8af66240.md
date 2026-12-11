---
name: waiting-tasks-handoff-and-preview
overview: 在已支持 waiting/running 任务展示的 `#waitingTasks` 页面上，增加可随时发起的“转交至现有团队/Worker”入口，并在右侧新增第三栏文本文件预览。
design:
  architecture:
    framework: react
    component: shadcn
  styleKeywords:
    - Warm Minimalism
    - Soft Cards
    - Three-column Workspace
    - Blue Accent
    - Micro-interaction
  fontSystem:
    fontFamily: Noto Sans
    heading:
      size: 16px
      weight: 600
    subheading:
      size: 12px
      weight: 600
    body:
      size: 12px
      weight: 400
  colorSystem:
    primary:
      - "#3B6FB6"
      - "#A67C20"
      - "#2E7D5B"
    background:
      - "#FBFCFA"
      - "#FFFFFF"
      - "#F4F9FF"
      - "#FAF3DF"
    text:
      - "#272C29"
      - "#6D7368"
      - "#3B6FB6"
    functional:
      - "#B9483E"
      - "#E8F4EE"
      - "#FBF1E5"
      - "#EAF1FA"
todos:
  - id: build-targets
    content: 用 [subagent:code-explorer] 校验后新增目标构建函数
    status: completed
  - id: handoff-dialog
    content: 实现常驻转交按钮与目标选择弹窗
    status: completed
    dependencies:
      - build-targets
  - id: files-preview
    content: 接入第三栏 artifacts 文本预览
    status: completed
    dependencies:
      - build-targets
  - id: responsive-styles
    content: 补齐三栏样式与响应式布局
    status: completed
    dependencies:
      - handoff-dialog
      - files-preview
  - id: i18n-verify
    content: 补充中英文案并验证构建与 lint
    status: completed
    dependencies:
      - responsive-styles
---

## User Requirements

- 保留上轮已完成的 `#waitingTasks` 页面能力：同时显示 waiting 与 running/active 任务，并用颜色图标区分。
- 在当前页面所有等待/运行任务的详情页中常驻增加“转交”按钮，可随时发起任务转交。
- 点击“转交”后弹出目标选择，从现有团队/Worker 中选择接收方，并将任务指派给该目标。
- 在页面右侧新增第三栏文件预览，展示当前任务的 artifacts 文件列表与文本内容。
- 保持现有“确认并转交”流程可用；新“转交”按钮与其区分，不改变原有 deferred handoff 行为。
- 在窄屏下合理降级布局，避免三栏拥挤。

## Core Features

- 常驻“转交”按钮：位于任务详情头部操作区，对 waiting 和 running 任务均可用。
- 团队/Worker 目标选择：按团队分组展示可选 worker，显示团队描述、分派 worker 与 worker 标识；选中后提交转交。
- 右侧文件预览：第三栏显示 artifacts 列表，点击文件后展示文本内容、加载状态、缺失提示与截断提示。
- 状态与反馈：转交提交中禁用按钮，成功或失败通过现有通知机制反馈；文件预览沿用现有错误提示。
- 响应式三栏布局：桌面端队列、详情、文件预览并排；窄屏堆叠展示。

## Tech Stack Selection

- 前端沿用现有 React 19、TypeScript、Vite、Radix UI 风格的本地 `ui` 组件、Phosphor 图标与 `styles.css` 自定义样式。
- 复用现有 `Dialog`、`Button`、`AiChatWorkspace` 与 `api` 层，不引入新依赖。
- 后端无需改动：`POST /api/tasks/:taskId/handoff` 已支持 `targetDefinition`，workspace 文件接口已支持 artifacts 文本读取。

## Implementation Approach

- 新增 handoff 目标构建逻辑，从 `Overview.teams` 与 `Overview.definitions` 生成候选列表；团队默认目标使用 `team.triage`，也允许选择 `team.workers`。只用 worker definition id 作为 `targetDefinition`，不把 team id 传给后端。
- 在 `WaitingTasksPage` 中增加常驻“转交”按钮和目标选择弹窗；提交时调用 `api.handoff(activeId, { targetDefinition })`，结束后关闭弹窗并 `refresh()`。
- 将 `AiChatWorkspace` 作为第三栏接入，新增可选 `defaultTab` 属性并默认设为 artifacts，避免重复实现 workspace 拉取、文件列表和文本预览。
- 保留现有 `result.handoff` 条件式“确认并转交”按钮，避免破坏既有 deferred handoff 流程；新按钮视觉与文案都区分。
- 性能：构建目标列表复杂度 O(T+D)，仅在 `data` 变化时 memo 化；文件预览沿用现有 stale-request guard，只在任务或 `data.generatedAt` 变化时拉取 workspace。
- 可靠性：候选目标需校验 definition 存在；未选目标、无任务、提交中均禁用确认；后端已限制 workspace 路径越界并将文本截断至 256 KiB。

## Implementation Notes

- 复用 `components/ui/dialog.tsx` 的 Radix Dialog，不新增弹窗基础组件。
- 复用 `WorkersPage` 的团队展示约定：`team.description` 通过 `tr()` 渲染，`team.triage` 作为团队默认 worker。
- 候选目标需去重并过滤 `data.definitions` 中不存在的 worker；无可用目标时弹窗展示空状态。
- 新“转交”按钮放在 `.aichat-thread-actions`，现有“打开任务”与“确认并转交”保持可用；必要时让操作区换行。
- 文件预览传入 `taskId={activeId}`、`tasksStamp={data.generatedAt}`；无选中任务时展示空状态。
- 错误反馈沿用现有 `notify()`；workspace 内部继续用 `console.error` 记录技术错误，不输出敏感信息。
- 不改动后端与 API 契约；避免扩大到任务完成态、路由重构或新建 team 配置功能。

## Architecture Design

```mermaid
flowchart LR
  App[App 页面路由] --> Waiting[WaitingTasksPage]
  Waiting --> Queue[waiting 与 running 队列]
  Waiting --> Detail[任务详情与回答区]
  Waiting --> Targets[handoffTargets 构建候选]
  Targets --> Dialog[团队与 Worker 选择弹窗]
  Dialog --> Handoff[api.handoff 携带 targetDefinition]
  Dialog --> Refresh[refresh 更新 overview]
  Waiting --> Workspace[AiChatWorkspace 默认 artifacts]
  Workspace --> Snapshot[api.workspaceSnapshot]
  Workspace --> File[api.workspaceFile]
```

## Directory Structure

```text
d:/my_git/opensuperagent/frontend/src/
├── lib/
│   └── handoffTargets.ts  # [NEW] 团队/Worker 转交目标构建函数。输入 Overview 的 teams 与 definitions，输出去重后的候选目标；团队项使用 triage，worker 项使用 definition id；过滤不存在或未启用的 worker。
├── pages/
│   └── WaitingTasksPage.tsx  # [MODIFY] 增加常驻“转交”按钮、目标选择弹窗状态与提交逻辑；接入第三栏 AiChatWorkspace；保留现有 deferred handoff 确认按钮和 waiting/running 状态展示。
├── components/
│   └── AiChatWorkspace.tsx  # [MODIFY] 增加可选 defaultTab 属性，默认保持 changes；WaitingTasksPage 传入 artifacts，使文件预览默认展示 artifacts。
├── styles.css  # [MODIFY] 将 .waiting-layout 扩展为三栏；补充转交弹窗候选列表、选中态、按钮操作区换行样式；完善 1180px、980px、900px、700px 断点下的响应式布局。
└── locales/
    ├── en.ts  # [MODIFY] 新增转交按钮、弹窗标题/说明、团队与 Worker 标签、空状态、提交中、成功提示等英文文案。
    └── zh.ts  # [MODIFY] 新增对应中文文案，并描述第三栏文件预览的用途。
```

## Key Code Structures

- `HandoffTarget` 建议包含 `definitionId`、`teamId`、`workerId`、`labelKey` 或展示名、`triage` 标记，用于弹窗渲染与提交。
- `buildHandoffTargets(teams, definitions)` 应为纯函数，返回稳定顺序的候选列表：先团队默认目标，再团队 worker，最后可补充未归属 definition；重复 definition id 只保留一次。

## 设计风格

沿用项目现有暖色、卡片式、低密度信息风格，扩展为清晰的三栏工作台：左侧任务队列、中间任务详情、右侧文件预览。整体保持柔和边框、浅色背景、细微阴影和克制的蓝/琥珀状态强调色。

## 页面布局

- 左栏：waiting/running 任务队列，保留黄色时钟与蓝色旋转图标。
- 中栏：任务详情、回答区、时间线、常驻“转交”按钮；顶部操作区使用换行策略避免拥挤。
- 右栏：文件预览面板，复用 workspace 文件列表与文本预览；默认展示 artifacts，文件选中态使用蓝色强调。

## 转交弹窗

- 使用居中 Dialog，宽度约 520px，半透明遮罩与轻微模糊。
- 弹窗内按团队分组，每组显示团队标识、描述、分派 worker 与可选 worker。
- 候选项采用单选列表，悬停有浅色反馈，选中项带蓝色边框与淡蓝背景。
- 底部展示“取消/确认转交”，提交中显示旋转图标并禁用操作。

## 文件预览

- 第三栏顶部为 Artifacts 标题与文件数量；列表项展示文件图标、路径与大小。
- 预览区使用浅灰白背景、等宽文本、自动换行；加载、文件缺失、内容截断均有明确提示。
- 窄屏下三栏改为纵向堆叠，文件预览作为独立完整宽度面板显示在详情之后。

## 交互细节

- 按钮、列表项、弹窗选项均带 160ms 过渡。
- 所有可点击元素使用现有 focus ring 与 disabled 状态。
- 状态色保持语义一致：琥珀表示等待，蓝色表示运行/当前选中，绿色表示成功，红色表示错误。

## Agent Extensions

### SubAgent

- **code-explorer**
- Purpose: 复核现有 handoff、workspace 文件预览、团队数据和页面布局调用点。
- Expected outcome: 确认复用路径与修改范围，避免重复实现或引入无关后端改动。