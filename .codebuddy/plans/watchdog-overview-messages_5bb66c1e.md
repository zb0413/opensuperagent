---
name: watchdog-overview-messages
overview: 将 watchdog 消息从 connections 页面移除，改为在 overview 的 Watchdog 卡片展示消息统计（总数/待处理/最近时间）；点击卡片弹出 Dialog 展示 watchdog 消息列表，并支持后端全文搜索与分页。
todos:
  - id: backend-messages
    content: 用[mcp:codegraph]核对调用链，扩展后端消息查询与统计
    status: completed
  - id: frontend-api
    content: 更新前端 API 类型与 messages 搜索参数
    status: completed
    dependencies:
      - backend-messages
  - id: message-components
    content: 新增共享消息列表与 watchdog 消息弹窗
    status: completed
    dependencies:
      - frontend-api
  - id: overview-card
    content: 改造 overview Watchdog 卡片并接入弹窗
    status: completed
    dependencies:
      - message-components
  - id: connections-filter
    content: 过滤 connections 的 watchdog 来源、tab 与消息
    status: completed
    dependencies:
      - message-components
  - id: i18n-styles
    content: 补充中英文案与可点击卡片样式
    status: completed
    dependencies:
      - overview-card
      - connections-filter
  - id: verify
    content: 运行类型检查和构建，验证搜索与过滤
    status: completed
    dependencies:
      - i18n-styles
---

## 用户需求

- `#connections` 页面不再显示 watchdog 信息：隐藏 watchdog 来源卡片、来源 tab，并在“所有来源”消息流中排除 watchdog 消息。
- `#overview` 的 Watchdog 卡片改为展示 watchdog 消息统计：消息总数、待处理数、最近消息时间；不再展示停滞阈值。
- 点击 Watchdog 卡片后，在当前页面打开 Dialog，展示 watchdog 消息列表。
- Dialog 内支持搜索，搜索由后端 `/api/messages` 的 query 参数完成，并支持分页。

## 核心功能

- Watchdog 卡片统计展示与点击入口。
- Watchdog 消息列表弹窗。
- 后端消息全文子串搜索与分页。
- connections 页面 watchdog 全量过滤。

## 技术栈选择

- 沿用现有前端技术栈：React 19、Vite 8、TypeScript、Tailwind CSS 4、radix-ui Dialog、`@phosphor-icons/react`。
- 沿用现有后端技术栈：Node.js、TypeScript、Prisma、`ConsoleView` 读模型与原生 HTTP 路由。
- 沿用现有 i18n 方案：同步维护 `frontend/src/locales/zh.ts` 与 `frontend/src/locales/en.ts`。
- 不引入新框架、新路由库或新状态管理库。

## 实现方案

- 后端统一扩展消息查询：`ConsoleView.messages(source?, offset?, query?)` 使用同一个 Prisma `where` 同时服务于 `findMany` 与 `count`，保证分页总数准确。
- 当 `source` 为空时，默认排除 `system` 与 `watchdog`；当 `source` 明确为 `watchdog` 时仍可查询，供 overview 弹窗使用。
- query 搜索采用 Prisma `contains` 子串匹配 `preview`、`threadId`、`externalId`、`actorId` 等字段，保持 SQLite/PostgreSQL 兼容；后端对 query 做 `trim` 与长度限制，避免异常长查询。
- `overview.watchdog` 新增 `messageCount` 与 `lastMessageAt`，来源于已有的 `sourceCounts` 中 `watchdog` 记录；保留旧字段以兼容现有调用。
- 前端新增共享消息列表组件，抽取 `ConnectionsPage` 现有消息行渲染，供 connections 与 watchdog 弹窗复用，避免重复实现。
- Watchdog 弹窗通过 `api.messages("watchdog", offset, query)` 拉取数据；搜索输入使用 debounce，并在 query 变化时重置分页 offset。

## 性能与可靠性

- 搜索为数据库端过滤，复杂度取决于 Prisma 提供者的 `contains` 扫描能力；通过限定 `source="watchdog"`、100 条分页、query 长度限制和前端 debounce 降低开销。
- 每次请求复用同一 `where` 进行列表与计数，避免总数与列表条件不一致。
- 弹窗请求使用取消标记或等价机制丢弃过期响应，避免快速输入或快速翻页导致旧结果覆盖新结果。
- 不在日志或错误提示中输出消息正文或敏感载荷，UI 仅展示简短错误信息。

## 架构设计

- 数据层：Prisma `trigger` 表为消息源，Prisma `inbox` 补充路由信息。
- API 层：`ConsoleView` 负责聚合 overview 与消息读模型；`server.ts` 负责参数解析与校验。
- 前端 API 层：`api.ts` 统一封装 `/api/messages` 请求与类型定义。
- UI 层：`App.tsx` 负责 overview 卡片入口与弹窗开关；`WatchdogMessagesDialog.tsx` 负责搜索、分页、加载、错误与空态；`MessageList.tsx` 负责复用消息行渲染；`ConnectionsPage.tsx` 负责过滤 watchdog 来源与消息。

## 实现注意事项

- `ComponentCard` 新增可选 `onClick`，仅在传入时渲染为可点击 button，避免影响 Sandbox 与 Scheduler 卡片。
- connections 页面过滤应同时覆盖来源卡片、tab 和“所有来源”消息流；消息流过滤必须在后端完成，否则分页 `total` 会不准确。
- `source="watchdog"` 查询不能被全局排除逻辑误伤，弹窗必须能明确取到 watchdog 消息。
- overview 卡片展示字段替换为用户确认的消息统计：`messageCount`、`pending`、`lastMessageAt`；`stallAfterSec` 仅保留数据兼容，不再展示。
- 复用现有 `.search-input`、`.message-list`、`.list-footer`、Dialog 组件与按钮样式，保持视觉一致。

## 目录结构

```text
d:/my_git/opensuperagent/
├── backend/
│   ├── src/
│   │   ├── api/
│   │   │   ├── console-view.ts
│   │   │   │   # [MODIFY] 在 overview.watchdog 中新增 messageCount 与 lastMessageAt；
│   │   │   │   # 扩展 messages(source?, offset?, query?)，统一构造 where，支持 watchdog 过滤和子串搜索；
│   │   │   │   # 保证 findMany 与 count 使用同一查询条件。
│   │   │   └── server.ts
│   │   │       # [MODIFY] 解析 /api/messages 的 query 参数，执行 trim、长度校验与 offset 校验；
│   │   │       # 将 query 传入 ConsoleView.messages。
├── frontend/
│   ├── src/
│   │   ├── api.ts
│   │   │   # [MODIFY] 更新 Overview.watchdog 类型，增加 messageCount/lastMessageAt；
│   │   │   # api.messages 增加 query 参数并拼接到 URL。
│   │   ├── components/
│   │   │   ├── MessageList.tsx
│   │   │   │   # [NEW] 从 ConnectionsPage 抽取共享消息行渲染；
│   │   │   │   # 展示来源图标、来源名、发送者、时间、preview、路由标签和任务跳转。
│   │   │   └── WatchdogMessagesDialog.tsx
│   │   │       # [NEW] watchdog 消息弹窗；
│   │   │       # 复用 Dialog、搜索框、MessageList、分页和 EmptyState；
│   │   │       # 调用 api.messages("watchdog", offset, query)，处理 debounce、loading、error、empty。
│   │   ├── pages/
│   │   │   └── ConnectionsPage.tsx
│   │   │       # [MODIFY] 过滤 data.sources 中的 watchdog 卡片与 tab；
│   │   │       # 使用 MessageList 复用消息行；“所有来源”依赖后端过滤排除 watchdog。
│   │   ├── App.tsx
│   │   │   # [MODIFY] Watchdog 卡片改显消息统计并增加 onClick；
│   │   │   # 新增 watchdog 弹窗状态并渲染 WatchdogMessagesDialog；
│   │   │   # ComponentCard 支持可选点击行为。
│   │   ├── styles.css
│   │   │   # [MODIFY] 增加可点击 component-card 的 hover/focus/cursor 样式；
│   │   │   # 增加 watchdog 弹窗内容区、消息列表高度和响应式样式。
│   │   └── locales/
│   │       ├── zh.ts
│   │       │   # [MODIFY] 新增/调整 watchdog 卡片统计、弹窗标题、描述、搜索占位符、空态等中文文案。
│   │       └── en.ts
│   │           # [MODIFY] 同步新增/调整对应英文文案。
</text>

## MCP

- **codegraph**
- 用途：改动前核对 `ConsoleView.messages`、`Overview.watchdog`、`ComponentCard`、`ConnectionsPage` 的定义与调用链。
- 预期结果：确认所有受影响符号和调用点，避免漏改后端过滤、前端类型或卡片复用逻辑。