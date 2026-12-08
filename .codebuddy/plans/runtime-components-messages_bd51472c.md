---
name: runtime-components-messages
overview: 在 Overview 的「运行时组件」区域新增 Router、Handoff、Delivery 三个卡片（pending/已处理消息数），点击打开类似 Watchdog 的消息弹窗（最新消息、分页、搜索）；同时让 handoff 不再出现在 Connections 页。
todos:
  - id: verify-call-sites
    content: 用 [subagent:code-explorer] 复核消息模型、调用点与测试
    status: completed
  - id: extend-backend-stats
    content: 扩展后端统计与虚拟消息查询并排除 handoff
    status: completed
    dependencies:
      - verify-call-sites
  - id: add-runtime-dialog
    content: 新增通用消息弹窗并替换 Watchdog 弹窗
    status: completed
    dependencies:
      - verify-call-sites
  - id: update-overview-ui
    content: 在 Overview 增加三张卡片并更新样式文案
    status: completed
    dependencies:
      - extend-backend-stats
      - add-runtime-dialog
  - id: hide-handoff-connections
    content: 过滤 Connections 卡片、Tab 与消息流中的 handoff
    status: completed
    dependencies:
      - extend-backend-stats
  - id: update-tests
    content: 补充后端单测与 e2e fixture 和断言
    status: completed
    dependencies:
      - extend-backend-stats
      - add-runtime-dialog
      - update-overview-ui
      - hide-handoff-connections
---

## User Requirements

在 Overview 的「运行时组件」区域增加 Router、Handoff、Delivery 三个组件卡片。每个卡片显示 pending 与已处理消息数，点击后展开消息列表，支持查看最新消息、分页和搜索，交互方式参考现有 Watchdog。Handoff 不再显示于 Connections 页面。

## Product Overview

运行时组件区域从原有 Watchdog、Sandbox、Scheduler 扩展为六张卡片。新增卡片保持现有卡片风格：图标、名称、运行状态、消息总数和关键计数。点击 Router、Handoff、Delivery 或 Watchdog 卡片时打开统一消息弹窗。

## Core Features

- 新增 Router、Handoff、Delivery 三张组件卡片。
- 卡片展示 pending、已处理消息数和最近消息时间。
- 点击卡片展开消息列表，展示最新消息。
- 弹窗支持按消息内容、任务标识等搜索，并支持上一页、下一页。
- Handoff 从 Connections 的卡片、来源 Tab 和默认消息流中移除。

## Tech Stack Selection

- 前端沿用 React + TypeScript、现有 CSS、本地 Button/Dialog 组件和 Phosphor 图标。
- 后端沿用 Node.js + TypeScript、Prisma 数据访问和现有 ConsoleView 读模型。
- 不引入新依赖，不需要数据库 schema 迁移，复用 `Trigger`、`Inbox`、`Delivery` 三张现有表。

## Implementation Approach

采用「Overview 聚合统计 + 虚拟消息来源」方案：

1. 在 `ConsoleView.overview()` 中一次性聚合 Router、Handoff、Delivery 的 pending、processed、total 和 lastMessageAt，返回统一的 `runtimeComponents` 读模型。
2. 扩展现有 `/api/messages` 的 `source` 语义：

- `handoff` 已有真实 trigger source，可直接使用。
- `router` 作为虚拟来源，查询 `Inbox.target="router"` 关联的 trigger。
- `delivery` 作为虚拟来源，将 Delivery 记录映射为消息视图。

3. 将现有 Watchdog 弹窗抽象为通用消息弹窗，四种来源共用搜索、分页、错误态、空态和关闭重置逻辑。
4. 为 Delivery 消息增加通用状态路由展示，避免被错误渲染成任务跳转。

关键决策：

- 复用 `/api/messages` 可避免新增 API 和前端请求分支，保持 Watchdog 体验一致。
- 使用统一 `runtimeComponents` 读模型，便于卡片和弹窗共享配置，避免多个顶层字段散落。
- Delivery 没有 trigger 记录，映射为消息视图是最小侵入方案；通过 `route.kind="status"` 区分任务路由与投递状态。
- Handoff 默认消息流过滤放在后端，Connections 卡片和 Tab 过滤放在前端，确保页面完全不显示。

## Implementation Notes

- 统计使用 Prisma `groupBy` 或批量 count，避免逐条加载并计数；消息列表保持每页 100 条。
- `ConsoleView.messages()` 当前逐条查询 inbox routes；虚拟 router 来源应改为按本页 `triggerId` 批量查询 inbox，减少 100 次左右的单条查询。
- 搜索沿用 Watchdog 的 300ms 防抖、切换搜索重置 offset、请求取消标志和 `loadedKey` 加载态。
- 消息映射、卡片配置、i18n 文案使用静态 kind 映射，避免动态 key 造成类型或翻译缺失问题。
- 保持 Watchdog 现有可点击行为和查询不变；仅替换实现为通用弹窗。
- Connections 默认消息查询需排除 handoff；不要改动手写任务创建、HandoffService 或 DeliveryService 的业务流程。
- 不记录消息正文或用户标识到日志，沿用现有错误处理路径。

## Architecture Design

- Overview 页面读取 `Overview.runtimeComponents` 渲染六张卡片。
- 卡片点击设置 `messagesKind`，通用弹窗根据 kind 调用 `api.messages(kind, offset, query)`。
- `/api/messages` 进入 `ConsoleView.messages()`：
- 真实来源：按 `Trigger.source` 查询。
- router：按 router inbox 关联 trigger 查询。
- delivery：按 Delivery 表查询并映射为消息视图。
- Connections 页面从 `data.sources` 中过滤 watchdog 与 handoff；后端默认消息流同时排除 handoff。
- 该改动不新增架构模式，只扩展现有 ConsoleView 读模型和 Overview 组件组合。

## Directory Structure

### Backend

- `backend/src/api/console-view.ts` # [MODIFY] 在 `overview()` 增加 `runtimeComponents` 聚合统计；扩展 `messages()` 支持 router、handoff、delivery；默认消息流排除 handoff；批量加载 routes。
- `backend/test/console-view.test.ts` # [MODIFY] 增加 overview 统计、虚拟来源消息列表、搜索、分页和默认排除 handoff 的回归断言。

### Frontend

- `frontend/src/api.ts` # [MODIFY] 定义 `RuntimeComponentKind`、`RuntimeComponentStats`、`MessageRouteView`；将 `Overview.runtimeComponents` 纳入类型；调整 `InboundMessage.routes` 类型。
- `frontend/src/components/ComponentMessagesDialog.tsx` # [NEW] 通用消息弹窗。接收 kind、open、onClose、onTask；统一实现搜索防抖、分页、空态、加载态、错误态和关闭重置。
- `frontend/src/components/WatchdogMessagesDialog.tsx` # [DELETE] 被通用消息弹窗替代，避免重复逻辑。
- `frontend/src/App.tsx` # [MODIFY] 用 `messagesKind` 状态替换 `watchdogOpen`；挂载通用弹窗；Overview 增加 Router、Handoff、Delivery 三张 ComponentCard，并配置 kind 点击。
- `frontend/src/components/MessageList.tsx` # [MODIFY] 支持 `route.kind="status"` 的状态标签；router 标签继续走原逻辑；任务路由保持可点击。
- `frontend/src/components/shared.tsx` # [MODIFY] `SourceIcon` 增加 router、handoff、delivery 的图标映射，复用现有 Phosphor 图标。
- `frontend/src/lib/presentation.ts` # [MODIFY] `sourceLabels` 增加 router、handoff、delivery 的显示名。
- `frontend/src/pages/ConnectionsPage.tsx` # [MODIFY] 在来源过滤中排除 handoff，确保卡片、Tab 和切换来源列表均不显示。
- `frontend/src/locales/en.ts` # [MODIFY] 增加三组卡片文案、三类弹窗文案、搜索占位符、空态说明；更新组件数量文案。
- `frontend/src/locales/zh.ts` # [MODIFY] 增加对应中文文案；更新组件数量文案。
- `frontend/src/styles.css` # [MODIFY] 将 watchdog 弹窗样式泛化；调整六卡片的网格边框和 1000px、移动端响应式规则；补充状态标签样式。

### E2E

- `e2e/fixtures.ts` # [MODIFY] 补充 `runtimeComponents` fixture；mock `/api/messages` 的 router、handoff、delivery 来源；避免返回空对象导致前端异常。
- `e2e/app.spec.ts` # [MODIFY] 将组件卡片数量断言更新为 6；增加点击新卡片打开弹窗、搜索请求参数和 Connections 不显示 handoff 的断言。

## Key Code Structures

```ts
export type RuntimeComponentKind = "watchdog" | "router" | "handoff" | "delivery";

export interface RuntimeComponentStats {
  active: boolean;
  pending: number;
  processed: number;
  messageCount: number;
  lastMessageAt: string | null;
}

export interface MessageRouteView {
  target: string;
  status: string;
  runId: string | null;
  kind?: "router" | "task" | "status";
  label?: string;
}
```

## Agent Extensions

### SubAgent

- **code-explorer**
- Purpose: 复核消息模型、Overview 调用链、Connections 过滤点和测试覆盖，确保改动范围完整。
- Expected outcome: 给出精确文件、符号和状态语义清单，确认无遗漏调用点后再进入实现。