---
name: memory-workspace-view-and-worker-prompt
overview: 为 Worker 补充记忆工具使用提示并消除 Pizza 提示词冲突；后端增加按 workspace 分组/过滤的记忆查询，前端记忆页改为左侧 workspace 列表 + 右侧记忆列表，创建/编辑/删除均作用于选中 workspace。
design:
  architecture:
    framework: react
    component: shadcn
  styleKeywords:
    - Warm minimalism
    - Workspace navigation
    - Card panel
    - Responsive layout
    - Subtle hover states
  fontSystem:
    fontFamily: PingFang SC
    heading:
      size: 30px
      weight: 600
    subheading:
      size: 16px
      weight: 600
    body:
      size: 13px
      weight: 400
  colorSystem:
    primary:
      - "#C3694E"
      - "#8A9A75"
      - "#6C6A99"
    background:
      - "#FBFCFA"
      - "#F8F9F7"
      - "#FFFFFF"
      - "#FBF5F2"
    text:
      - "#272C29"
      - "#6E726D"
      - "#8B918D"
    functional:
      - "#B9483E"
      - "#1A7F37"
      - "#C8862B"
      - "#E8EBE7"
todos:
  - id: worker-prompt-guidance
    content: 改造 buildWorkerPrompt，加入记忆工具指引并删除 Pizza 冲突描述
    status: pending
  - id: repo-workspace-aggregation
    content: 实现 AgentMemoryRepo/Service 的 workspace 聚合与过滤入口
    status: pending
  - id: api-workspace-params
    content: 扩展 /api/memories 查询响应与 workspaceKey 读写参数
    status: pending
    dependencies:
      - repo-workspace-aggregation
  - id: frontend-api-types
    content: 扩展前端 API 类型与方法，透传 workspaceKey 和 workspaces
    status: pending
    dependencies:
      - api-workspace-params
  - id: memory-page-layout
    content: 改造记忆页为左侧 workspace 列表与右侧记忆视图
    status: pending
    dependencies:
      - frontend-api-types
  - id: styles-i18n-e2e
    content: 补充样式文案与 E2E 覆盖，运行类型检查和测试
    status: pending
    dependencies:
      - memory-page-layout
---

## Product Overview

在现有记忆管理功能上补充两点：Worker 需要清楚知道何时保存与召回工作区记忆；记忆管理页需要按 workspace 分组展示，支持点击左侧 workspace 查看对应记忆。

## Core Features

- Worker 系统提示词包含记忆工具使用规则，明确何时调用 `memory_recall`、何时调用 `memory_save`，并删除 Pizza 模式下“唯一模型工具是 native CLI”的冲突描述。
- 后端支持按 `workspaceKey` 查询记忆，并返回所有已有记忆的 workspace 分组及数量。
- 记忆管理页左侧显示 workspace 列表，点击后右侧展示该 workspace 的记忆、统计与搜索结果。
- 新建、编辑、删除记忆均作用于当前选中的 workspace；没有 workspace 时不显示新建入口，等待 Agent 或接口写入后再出现。

## Tech Stack Selection

- 后端沿用 Node.js、TypeScript、Prisma、SQLite/PostgreSQL 双 provider 与现有 `Store`/`AgentMemoryRepo`/`AgentMemoryService` 分层。
- 前端沿用 React 19、TypeScript、Vite、Radix 封装的本地 `components/ui/*` 组件与 `styles.css`。
- 无需新增数据库迁移：已有 `agent_memories.workspace_key` 列与索引足以支持分组与过滤。

## Implementation Approach

采用“补齐提示词 + 打通 workspace 维度 API + 改造现有记忆页”的方式。Worker 提示词直接复用 `buildWorkerPrompt()` 生成逻辑；后端在现有 `GET /api/memories` 上做向后兼容扩展；前端保留原表格和编辑弹窗，仅增加 workspace 导航与 `workspaceKey` 透传。

关键决策：

- `workspaceKey` 作为唯一分组维度，所有读写都经过 `AgentMemoryService.resolveWorkspaceKey()` 归一化，避免 Windows 盘符大小写与相对路径差异。
- workspace 汇总用 Prisma `groupBy` 一次性聚合，避免逐 workspace 查询造成 N+1。
- `GET /api/memories` 响应新增字段但保留 `memories`，降低对现有调用方的影响。
- 空 workspace 列表时禁用新建，符合用户确认结果，避免创建到与列表无关的 `process.cwd()` 键下。

```mermaid
flowchart LR
  W[Worker prompt and memory tools] --> S[AgentMemoryService]
  C[MemoryPage] --> A[API /api/memories]
  A --> S
  S --> R[AgentMemoryRepo]
  R --> DB[(SQLite or PostgreSQL)]
```

## Implementation Notes

- `AgentMemoryRepo.listWorkspaces()` 使用 `currentClient().agentMemory.groupBy({ by: ["workspaceKey"], _count: { _all: true } })`，按数量倒序、键名升序稳定排序；只返回已有记忆的 workspace。
- 选中 workspace 的记忆列表继续使用 `listAll(workspaceKey, 200)`，其现有 `importance desc, updatedAt desc` 排序和上限保持不变。
- `GET /api/memories?workspaceKey=...` 传 `workspaceKey` 到 `memory.list({ workspaceKey })`；无参数时仍回退到当前 `process.cwd()` 行为，保证 CLI/旧调用兼容。
- `POST`/`PUT` 从请求体读取可选 `workspaceKey`；`DELETE` 从 query string 读取，前端必须使用 `encodeURIComponent`。
- `MemoryPage` 初次加载时获取 `workspaces`；若当前选择无效，回退到第一项并只触发一次受控刷新，避免 effect 循环。
- 切换 workspace 时清空搜索词；创建或删除后重新加载 workspace 汇总和当前列表，若最后一个记忆被删除则自动切换到下一个 workspace 或空态。
- 不记录记忆正文到日志；沿用 `sanitizeMemoryToolArgs/Result` 与 `settings.redact` 的现有脱敏方式。
- 性能上 workspace 聚合复杂度约为 O(n)，列表读取为 O(log n + 200)；瓶颈只可能在记忆总量很大时，当前每 workspace 200 条上限和索引可控制开销。

## Architecture Design

- 提示词层：`worker/loop.ts` 生成 Worker 系统提示词，pizza/pi 两条分支共享记忆工具规则。
- 会话层：`pizza-agent.ts` 与 `pi-agent.ts` 已注册并执行 memory tools，本方案只调整提示词说明，不改工具执行链。
- 服务层：`AgentMemoryService` 增加 workspace 汇总入口，继续负责归一化、脱敏、校验。
- 存储层：`AgentMemoryRepo` 增加 `listWorkspaces()`，复用 Prisma client 与现有迁移。
- API 层：`server.ts` 统一在 `/api/memories` 处理过滤、分页参数兼容、写入键透传。
- UI 层：`MemoryPage` 管理 workspace 选择与记忆列表，`MemoryEditorDialog` 透传 `workspaceKey`。

## Directory Structure

本方案不新增文件，修改文件如下。

```
d:/my_git/opensuperagent/
├── backend/
│   ├── src/
│   │   ├── worker/
│   │   │   └── loop.ts # [MODIFY] 扩展 buildWorkerPrompt：pizza/pi 两分支均加入 memory_recall/memory_save/memory_delete 使用时机；删除 pizza 分支“the only model tool is Pizza native cli”，改为 native CLI 与记忆工具并存；保留 MCP、skills、_submit_result 原有说明。
│   │   ├── storage/
│   │   │   └── repos/agent-memories.ts # [MODIFY] 新增 WorkspaceSummary 类型与 listWorkspaces()，用 Prisma groupBy 聚合 workspaceKey 与 count，稳定排序供 API 使用。
│   │   ├── memory/
│   │   │   └── service.ts # [MODIFY] 暴露 workspace 汇总方法，复用 repo.listWorkspaces()；保持 resolveWorkspaceKey、redact、list 的既有行为。
│   │   └── api/
│   │       └── server.ts # [MODIFY] GET /api/memories 支持 workspaceKey 查询并返回 workspaces/memories/workspaceKey；POST/PUT body 与 DELETE query 支持 workspaceKey，缺省时保持 process.cwd() 回退。
│   └── test/
│       ├── storage.test.ts # [MODIFY] 覆盖 AgentMemoryRepo.listWorkspaces() 的多 workspace 聚合、计数与排序。
│       ├── memory.test.ts # [MODIFY] 覆盖 AgentMemoryService 的 workspace 汇总与按 key 过滤列表。
│       ├── pizza-runtime.test.ts # [MODIFY] 断言 Worker 提示词包含记忆工具规则且不再包含旧冲突语句。
│       └── pi-runtime.test.ts # [MODIFY] 断言 pi 分支提示词包含记忆工具规则与正确调用边界。
├── frontend/
│   ├── src/
│   │   ├── api.ts # [MODIFY] 新增 MemoryWorkspaceView/MemoriesResponse，MemoryInput 增加 workspaceKey；api.memories/createMemory/updateMemory/deleteMemory 传递 workspaceKey 并解析新响应。
│   │   ├── pages/
│   │   │   └── MemoryPage.tsx # [MODIFY] 管理 workspaces 与 selectedWorkspaceKey；新增左侧 workspace 列表、点击选中、空态禁用新建、统计/搜索/表格随选中项更新，删除后刷新分组。
│   │   ├── components/
│   │   │   └── MemoryEditorDialog.tsx # [MODIFY] 接收 workspaceKey 并加入创建/更新 payload；编辑已有记忆时优先使用 memory.workspaceKey。
│   │   ├── locales/
│   │   │   ├── zh.ts # [MODIFY] 增加 workspace 列表标题、空 workspace 提示、新建禁用提示等中文案，并更新记忆页描述。
│   │   │   └── en.ts # [MODIFY] 增加对应英文案，保持中英键一致。
│   │   └── styles.css # [MODIFY] 新增页面内 workspace 侧栏、两项布局、选中态、计数徽标、空态与响应式样式；沿用现有暖色极简风格。
│   └── package.json # [READ ONLY] 已确认使用 React 19、Radix、Tailwind/Vite，无需新增依赖。
└── e2e/
    ├── mocks/
    │   └── memory-state.ts # [MODIFY] 按 workspaceKey 存储/过滤/更新/删除，新增 workspace 汇总，覆盖两个现有 mock workspace。
    ├── fixtures.ts # [MODIFY] GET /api/memories 读取 workspaceKey query 并返回 workspaces；POST/PUT/DELETE 透传 workspaceKey。
    └── memories.spec.ts # [MODIFY] 验证左侧 workspace 列表、切换过滤、请求体携带 workspaceKey、空列表禁用新建。
```

## Key Code Structures

```ts
export interface MemoryWorkspaceView {
  workspaceKey: string;
  count: number;
}

export interface MemoriesResponse {
  workspaces: MemoryWorkspaceView[];
  memories: MemoryView[];
  workspaceKey: string | null;
}

export interface MemoryInput {
  key: string;
  title: string;
  content: string;
  importance: number;
  workspaceKey?: string;
}
```

## Design Approach

保留现有控制台的暖色极简风格和全局左侧导航，仅在记忆页内部新增 workspace 导航列。页面从单列表改为“左侧分组导航 + 右侧内容区”，让 Agent 工作区与人工整理记忆在同一视图中可发现、可切换、可维护。

## Page Blocks

- 页面头部：沿用 `PageHeading`，展示标题、说明、刷新与新建按钮；无 workspace 时新建按钮禁用并给出说明。
- Workspace 侧栏：卡片式纵向列表显示每个 workspace 的短标签、完整路径 tooltip 与记忆数量；选中项使用暖色边框和浅色背景。
- 统计与筛选区：统计总数、平均重要度、最近更新；搜索框只作用于当前选中 workspace 的记忆。
- 记忆表格区：复用现有表头、行、importance badge 与空态；切换 workspace 时内容整体更新但不改变信息密度。
- 编辑弹窗：沿用现有 Dialog 表单，不额外暴露 workspace 输入；创建和编辑都归属当前选中 workspace。