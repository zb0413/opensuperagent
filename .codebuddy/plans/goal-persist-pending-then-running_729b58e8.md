---
name: goal-persist-pending-then-running
overview: 修改 /overview 与 Task runs 的「New goal」创建流程：HTTP 请求内同步落库一条 pending 状态的 Task，再让 Router/Worker 继续处理并最终转为 active（UI 显示 Running），确保 Task runs 列表能立即刷新出该任务。
todos:
  - id: reserve-task
    content: 使用 [mcp:codegraph] 核对调用链，在 app/server 新增同步落库 pending 预留任务并返回 taskId
    status: completed
  - id: adopt-reserved-task
    content: 改造 router/tools start_task：采用预留任务、更新 definition、初始化工作区并为 trigger 建 inbox
    status: completed
    dependencies:
      - reserve-task
  - id: status-refresh
    content: 确认 pending→active(Running) 流转与 Task runs 刷新即时可见，补充必要清理逻辑
    status: completed
    dependencies:
      - adopt-reserved-task
  - id: update-tests
    content: 更新 tasks-api 测试并新增预创建、采用、幂等与状态流转覆盖
    status: completed
    dependencies:
      - reserve-task
      - adopt-reserved-task
---

## 用户需求

在 `/overview` 页面（以及 Task runs 页的 New goal 入口）创建 goal 时，应先同步落库一条 `pending` 状态的任务，再进行后续处理（路由分类、Worker 执行），最后进入 `running` 状态；创建后 Task runs 列表应能刷新并立即看到该任务。

## 产品概述

当前点击 New goal 仅写入 trigger+inbox 并路由给 Router，HTTP 立即返回但不会创建 Task；真正落库发生在 Router LLM 调用 `start_task` 之后，存在明显延迟，导致任务不会立刻出现在 Task runs。本需求要求把"落库 pending 任务"提前到创建请求内同步完成，同时保留后续处理链路。

## 核心功能

- 创建 goal 时同步落库 Task，初始状态 `pending`，并与本次 trigger 关联。
- Router 随后对该任务进行分类/采用（更新为选定 Worker），不产生重复 Task。
- 任务经后续处理由 `pending` 进入 `running`（本仓库对应 `active`，界面显示为 "Running"）。
- Task runs 列表在创建后自动刷新并展示新任务。

## 技术栈

沿用现有：Node.js + TypeScript 后端、React + TypeScript 前端、Prisma（SQLite/PostgreSQL）、SSE 事件刷新、现有 Router/Worker 流水线与测试框架（node:test）。

## 实现思路

把"Task 落库"从 Router 异步阶段提前到 `POST /api/tasks` 同步阶段，同时保留 Router 对 worker definition 的分类能力，采用"预创建 + 采用"两阶段：

1. **预创建（同步、轻量）**：在 ingress 生成 trigger 后，同步插入一条 `status:"pending"`、`workspacePath:"pending"`、占位 definition、`originTriggerId=trigger.id` 的 Task；trigger 仍按 `router` 路由。仅做一次 DB insert，不在 HTTP 阶段做 git init / skill 快照，避免阻塞。
2. **采用（Router 阶段）**：Router 调用 `start_task` 时，现有 `findTaskForTrigger` 会命中该预留任务；扩展该分支，用 Router 选出的 `scopedDef` 更新其 definition、补做工作区/skills/session 初始化、为 task 建 inbox，并复用同一 Task，而非新建（保持幂等与去重）。
3. **进入 running**：worker loop 已有 `pending|waiting → active` 转换；UI 将 `active` 显示为 "Running"，无需新增 `running` 状态枚举。
4. **刷新可见**：`submitRequest` 创建后 `refresh()`、SSE 任意事件均广播 `tasks`、Task runs 依 `generatedAt/reload` 重载，任务即时出现。

**关键决策与权衡**

- 不在 HTTP 阶段直接调用 `createTaskForTrigger` 生成正式 Task：那会绕过 Router 分类，在多 Worker/Team 场景无法在请求时确定 definition；采用"预留 + 采用"保留分类能力。
- 用 `workspacePath === "pending"` 区分"预留未初始化"与"已初始化"任务，避免与 `start_task` 现有幂等复用语义冲突。
- 仅对"新目标且存在启用 Worker（非 unconfigured）"预创建，避免无人处理时产生永久 pending 的悬挂任务；Router 最终未 dispatch 的预留任务需要清理策略。

**性能**：POST 阶段仅一次 O(1) 的 insert；初始化沿用 `createTaskForTrigger`，无新增热路径或 N+1。

## 实现注意事项

- `backend/src/router/tools.ts`：`findTaskForTrigger` 复用分支（约 73-84 行）位于 definition 计算（约 86-117 行）之前，采用逻辑需先算出 `scopedDef` 再判断/更新。
- 新增 `TaskRepo.updateDefinition(id, spec)`（可选 `markInitialized`），沿用 `updateMany + updatedAt` 模式；`workspacePath` 由 `createTaskForTrigger` 的初始化流程落为真实路径。
- 事件刷新已具备：`submitConsole` 发出 `ingress` 事件，`server.ts` 对所有事件广播 `tasks`；可选在预创建时补发一条明确事件以唤醒其它客户端。
- 向后兼容：`IngressResult` 可新增可选 `taskId` 字段，不破坏现有调用；前端无需结构性改动，只需验证刷新链路。

## 架构设计

```mermaid
sequenceDiagram
  participant FE as 前端 New goal
  participant API as POST /api/tasks
  participant App as app.createGoal
  participant DB as Store/Task
  participant Router as Router.start_task
  participant Worker as Worker loop
  FE->>API: createTask(text, workingDir)
  API->>App: submitConsole + reserve
  App->>DB: ingress(trigger→router) + insert Task(pending)
  API-->>FE: 201 { trigger, taskId }
  FE->>FE: refresh() → Task runs 立即显示 pending
  App->>Router: pump() 处理 router inbox
  Router->>DB: 采用预留 Task，更新 definition，初始化，建 inbox
  Worker->>DB: pending → active (UI Running)
  Router-->>FE: SSE tasks 事件触发再次刷新
```

## 目录结构

```
backend/src/
├── app.ts                 # [MODIFY] 新增 createGoal：submitConsole 后对"新目标且启用 Worker"同步预创建 pending 预留 Task，关联 trigger，并把 taskId 写回结果。
├── api/server.ts          # [MODIFY] POST /api/tasks 改用 createGoal，响应携带 taskId；保持 400/201 与校验不变。
├── tasks/create.ts        # [MODIFY] 抽出占位 definition 常量与 reserveTaskForTrigger；提供"初始化已有预留 Task"路径（复用 ensureTaskWorkspace/prepare/snapshot/session 逻辑）。
├── router/tools.ts        # [MODIFY] start_task 复用分支升级为"采用预留 Task"：先算 scopedDef，再 updateDefinition、初始化、为 triggerIds 建 inbox；已初始化 Task 保持原幂等返回。
├── storage/repos/tasks.ts # [MODIFY] 新增 updateDefinition（及可选 markInitialized）方法，沿用 updateMany + updatedAt；保留 findTaskForTrigger/transition。
└── types.ts               # [MODIFY] 如新增字段，IngressResult 增加可选 taskId；TaskStatus 不新增 running（沿用 active）。
backend/test/
└── tasks-api.test.ts      # [MODIFY] 更新"POST 后 0 任务"相关断言为"1 条 pending 预留任务 + taskId"；新增采用、definition 更新、inbox 建立、idempotency、pending→active 覆盖。
frontend/src/
└── api.ts                 # [OPTIONAL] IngressResult 类型补充可选 taskId；如不用可不改。
（frontend/src/App.tsx、pages/TasksPage.tsx 仅验证刷新链路，预计无需改动）
```

## 关键代码结构

```ts
// backend/src/tasks/create.ts —— 预留任务的轻量入口
export async function reserveTaskForTrigger(input: {
  store: Store;
  triggerId: string;
  text: string;
  ownerId?: string;
}): Promise<Task>;

// backend/src/storage/repos/tasks.ts —— 采用阶段更新 Worker 定义
updateDefinition(id: string, definition: WorkerDefinitionSpec): Promise<boolean>;
```

## Agent Extensions

### MCP

- **codegraph**
- Purpose: 实施前精确核对 `createTaskForTrigger` / `startTask` / `findTaskForTrigger` / `submitConsole` 的调用链与引用点。
- Expected outcome: 确认所有受影响调用点，避免采用逻辑引入重复 Task 或破坏幂等语义。