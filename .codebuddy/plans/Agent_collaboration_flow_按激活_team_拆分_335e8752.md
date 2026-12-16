---
name: Agent collaboration flow 按激活 team 拆分
overview: "改造概览页 FlowCanvas：用每个已激活 team 的独立节点取代聚合 Teams 节点，全部由 Router 连出；点击 team 节点跳转到 #workers/<teamId> 并在 Workers 页自动筛选该 team。"
todos:
  - id: team-filter-nav
    content: 在 App.tsx 同步 hash 第二段到 workerTeamId，并让 WorkersPage 按 teamId 自动筛选该 team
    status: completed
  - id: flowcanvas-teams
    content: 改造 FlowCanvas：按 data.teams 生成独立 team 节点、动态布局与连线，并更新移动端列表
    status: completed
    dependencies:
      - team-filter-nav
  - id: verify
    content: 运行前端类型检查/构建及现有 workers e2e，验证节点跳转与自动筛选
    status: completed
    dependencies:
      - flowcanvas-teams
      - team-filter-nav
---

## 产品概述

改造概览页的「Agent collaboration flow」协作拓扑画布：把原本单一聚合的 Teams 节点拆分为每个已激活 team 的独立节点，并让 Router 分别连接到这些 team 节点。点击任意 team 节点即可跳转到 Workers 页面并自动筛选聚焦该 team。

## 核心功能

- 画布中每个已激活 team 单独呈现为一个节点，节点显示 team 标识、描述、worker 标签与进行中/总任务数，并保留激活状态指示。
- Router 通过「Route / triage」连线分别连到每个 team 节点；每个 team 继续连向 Pump，Supervisor 的中断连线同步覆盖各 team。
- 节点数量变化时画布自动纵向排布并动态调整高度，避免被 fitView 缩得过小。
- 移动端「Router → Teams」分组同样改为逐个列出 team。
- 点击 team 节点跳转 `#workers/<teamId>`，Workers 页自动选中该 team 并按其 worker 白名单筛选；无参数时保持显示全部。

## 技术栈

- 沿用现有前端：React + TypeScript + Vite；样式为原生 CSS（`frontend/src/styles.css`），基础 UI 组件为 shadcn 风格（`components/ui`），流程图使用 `@xyflow/react`，图标使用 `@phosphor-icons/react`。
- 纯前端改动：`Overview.teams` 已由后端 `loadTeams` 过滤为仅 `active: true` 的 team，`console-view.ts` 投影出 `id / description / triage / workers`，无需后端或数据结构改动。

## 实现思路

1. 在 `FlowCanvas` 的 `useMemo` 中移除聚合 `teams` 节点，遍历 `data.teams` 生成 id 为 `team-<team.id>`、type 仍为 `teams` 的节点（复用 `.node-teams`/`.icon-teams` 样式与 `RobotIcon`）。节点 `title=team.id`、`subtitle=tr(team.description)`、`tags=team.workers.slice(0,3)`、`onOpen=() => onNavigate("workers/" + team.id)`。
2. 用一次 `O(tasks)` 扫描构建 `definitionId → {active, total}` 的 Map，再按 team 的 `workers`（合并 `triage`）求和得到 `flow.workerMeta` 文案与 `active` 状态，避免 `O(teams × tasks)` 嵌套遍历。
3. 以 team 数量 `n` 动态布局：team 节点在 `x=540` 以 `teamSpacing≈138` 围绕中心 `y=120` 对称纵向排布（`y = 120 + (i-(n-1)/2)*spacing`）；Connectors/Router 与 Pump/Storage/Memory 对齐中心；支撑服务行整体下移到最低 team 之下；容器高度用 inline style `max(410, 410+(n-1)*spacing)` 覆盖 CSS 固定高度。
4. 边：每个 team 生成 `router → team`（`flow.edgeRoute`、橙色实线、随 `router.active` 动画）与 `team → pump`（`flow.dispatch`）；`supervisor → team` 按 team 复制原有虚线 abort 边。保留原 Handoff/Scheduler/EventBus 连线逻辑不变。
5. 空 team（`data.teams` 为空）时渲染一个 `disabled` 的占位 Teams 节点（复用现有 `FlowData.disabled` 与 `.node-disabled`），保证 Router→Pump 链路不断裂、画布不空白。
6. 移动端把「Router → Teams」组里的 `.mobile-workers` 列表由 `data.definitions` 改为遍历 `data.teams`，按钮点击 `onNavigate("workers/" + team.id)`，复用 `.mobile-workers` 样式（无新增 CSS）。
7. `App.tsx` 新增 `workerTeamId` 状态，在 `parseHash()` 初始化、`onHash` 与 `navigate` 中与现有 hash 第二段同步；渲染 WorkersPage 时传入 `teamId={workerTeamId}` 与 `key={`workers-${workerTeamId ?? "all"}`}`，通过重挂载让 `selected` 由 prop 正确初始化，规避 5s 数据刷新（`data.teams` 换引用）覆盖用户本地选择的问题。
8. `WorkersPage` 新增可选 prop `teamId?: string | null`，`selected` 初始值在 teamId 命中 `data.teams` 时取该 team，否则回退 `ALL`；无效 teamId 安全回退，其余 scope/筛选逻辑不变。

## 性能与可靠性

- 任务计数预聚合为 Map，节点/边构建总复杂度 `O(teams + tasks)`；`onNavigate` 为稳定 `useCallback`，`useMemo` 不会因刷新频繁重算。
- 不新增 effect 监听 `teams`，以 key 重挂载同步 hash，避免轮询刷新覆盖用户筛选。
- 向后兼容：`#workers`（无第二段）仍显示全部，taskGraph 的 hash 第二段逻辑保持不变，现有 e2e `workers.spec.ts` 不受影响。

## 组件关系示意

```mermaid
flowchart LR
  Connectors --> Router
  Router --> T1[team: 按 data.teams 逐个生成]
  Router --> T2[team: ...]
  T1 --> Pump
  T2 --> Pump
  Pump --> Storage
  Pump --> Memory
  Supervisor -. abort .-> T1
  T1 -- onOpen --> Hash["#workers/&lt;teamId&gt;"]
  Hash --> WorkersPage[WorkersPage 自动筛选 team]
```

## 目录结构

```
d:/my_git/opensuperagent/frontend/src/
├── App.tsx                       # [MODIFY] 新增 workerTeamId 状态并在 parseHash/onHash/navigate 同步 hash 第二段；向 WorkersPage 传 teamId 与用于重挂载的 key。
├── components/
│   └── FlowCanvas.tsx            # [MODIFY] 主画布移除聚合 Teams 节点，按 data.teams 生成独立 team 节点并动态布局/连线；移动端列出 team 并支持跳转；空 team 时用 disabled 占位节点兜底。
└── pages/
    └── WorkersPage.tsx           # [MODIFY] 新增 teamId prop，初始选中该 team 实现自动筛选，无效值回退 ALL，其余筛选逻辑保持不变。
```

- `frontend/src/styles.css` 与 `frontend/src/locales/{en,zh}.ts`：无需改动，复用现有 `.node-teams`/`.icon-teams`/`.mobile-workers` 样式与 `flow.edgeRoute`/`flow.dispatch`/`flow.workerMeta`/`flow.archTeamsSubtitle`/`workers.teamsMeta` 等文案。