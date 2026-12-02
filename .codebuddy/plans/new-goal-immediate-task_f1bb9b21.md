---
name: new-goal-immediate-task
overview: 让控制台“New goal”提交时同步创建可见的 pending 任务，不再依赖 LLM 配置；同时保持 Router/Worker 后续接管并避免重复任务。
todos:
  - id: verify-chain
    content: 使用 [subagent:code-explorer] 复核任务创建与收件箱改投链路
    status: completed
  - id: shared-task-creator
    content: 抽取共享任务创建助手并让 RouterTools 复用
    status: completed
    dependencies:
      - verify-chain
  - id: console-goal-flow
    content: 实现同步建任务、inbox 改投与 taskId 返回
    status: completed
    dependencies:
      - shared-task-creator
  - id: backend-tests
    content: 新增后端单测覆盖未配置、幂等与校验
    status: completed
    dependencies:
      - console-goal-flow
  - id: e2e-and-verify
    content: 更新 E2E 断言并运行测试与类型检查
    status: completed
    dependencies:
      - console-goal-flow
      - backend-tests
---

## 用户需求

- 在 `http://localhost:5173/#tasks` 点击 **New goal**、输入问题并提交后，当前只出现“Request queued”提示，任务列表没有新增任务。
- 期望提交目标时**同步创建**一条 `pending` 状态任务，任务列表立即可见，且不依赖 LLM/Router/Worker 是否已配置。
- 模型配置完成后，现有 Router/Worker 流程应能接管该任务推进；同一触发消息不得产生重复任务；其他来源（Feishu、webhook、定时任务、任务内追问）的流程保持不变。

## 产品概述

把“New goal”从“仅入队等待 Router 建任务”改为“先落库可见任务，再等待执行”。用户在未配置模型时也能看到目标被接收并处于等待状态；配置完成后任务自动进入既有执行链路。

## 核心功能

- 提交目标时创建 `pending` Task：objective 为用户输入，状态等待，任务详情具备独立工作区与 session。
- 将触发消息的执行收件箱从 `router` 改投到该 Task，使 WorkerLoop 在模型可用后直接消费。
- 利用既有 `originTriggerId → task` 映射保证 Router 后续处理同一 trigger 时复用任务，不重复创建。
- 接口返回 `taskId`，前端刷新后立即展示新任务；空文本仍返回 400。
- 新增后端单测与 E2E 断言，覆盖“未配置 LLM 也创建任务”和“提交后列表可见”。

## Tech Stack Selection

- 后端：现有 Node.js + TypeScript，`node:http` 自建 API（`backend/src/api/server.ts`），Prisma 风格仓储层（`backend/src/storage/repos/*`），Node `tsx --test` 单测。
- 前端：现有 React + TypeScript + Vite，手写 hash 路由，5 秒轮询 + SSE 触发 `refresh()`。
- 测试：后端 `npm test`，E2E Playwright `npm run test:e2e`，类型检查 `npm run typecheck`。
- 不引入新框架、新数据库、新状态管理；不改变用户 LLM 配置或 secrets。

## Implementation Approach

策略：保留 Ingress 作为唯一 Trigger 入口，在 `submitConsole()` 之后增加一步“引导式任务创建”，并复用 Router 已有的任务创建逻辑。

关键决策与理由：

1. **不绕过 Ingress**：继续通过 `submitConsole()` 写 trigger、payload、preview 与 ingress 事件，保证去重、来源校验和事件语义不变。
2. **抽取共享任务创建助手**：`RouterTools.createTaskRecord()` 目前是私有方法且包含工作区、技能快照、session 初始化；将其抽到 `backend/src/tasks/create.ts`，由 Router 与新的控制台创建路径共同调用，避免复制 20 多行副作用逻辑。
3. **用 inbox 改投而非双投递**：`submitConsole()` 对新目标会把 inbox item 指向 `router`。新增 `InboxRepo.retarget(triggerId, "router", taskId)` 把该 item 改投新任务。这样 WorkerLoop 能消费它，同时 `TaskRepo.findTaskForTrigger()` 能找到该任务；Router 的 `startTask()` 也会因 `findTaskForTrigger()` 返回既有任务而不会再建一个任务。
4. **默认 Worker 定义**：优先选已启用的 `triage`（种子定义中低风险、仅 `_read/_skill`、不 shell），否则取 `enabledDefinitions()[0]`；若无任何启用定义，返回 409 并给出明确错误，避免创建无法推进的“空壳任务”。
5. **不改动其他入口**：`/api/tasks/:id/messages` 已显式带 `taskId`，保持原样；Feishu/webhook/定时任务仍走原 Ingress → Router 路径。
6. **兼容前端**：`POST /api/tasks` 在 `IngressResult` 基础上附加可选 `taskId`；现有 toast 文案保留，避免不必要的 i18n/E2E 文案改动。

## Implementation Notes

- 当前现场：后端 `agent="unconfigured"`、`routing.router/worker=null`，`pumpOnce()` 中 `canRun=false`，所以 Router 不执行；这是“没有任务”的直接原因。方案不修改配置，而是让任务创建与配置解耦。
- 性能：每次提交只增加 1 次 Task insert、1 次 inbox 改投、1 次工作区/session 初始化；与现有 Router 创建任务成本相同，无 N+1 查询。
- 日志：复用 `events.emit()`，scope 使用新 `task.id`；不要额外输出完整 objective，避免与现有 `preview.slice(0,120/200)` 策略不一致。
- 风险控制：`void this.app.pump()` 保留不变；未配置模型时 WorkerLoop 仍不会运行，任务保持 `pending`，符合用户选择。
- 幂等边界：同一 `triggerId` 只会有一条任务映射；重复 POST 因 `externalId` 不同会生成两个独立目标，这是既有语义，不在本次改动范围。

## Architecture Design

```mermaid
flowchart LR
  A[New goal 提交] --> B[POST /api/tasks]
  B --> C[App.createConsoleGoal]
  C --> D[submitConsole 生成 Trigger]
  D --> E[选择默认 Worker 定义]
  E --> F[createTaskForTrigger 创建 pending Task]
  F --> G[Inbox 从 router 改投到 Task]
  G --> H[返回 taskId 并刷新列表]
  H --> I[模型配置后 WorkerLoop 执行]
  I --> J[Router startTask 复用既有 Task]
```

## Directory Structure

```text
d:/my_git/opensuperagent/
├── backend/src/
│   ├── tasks/
│   │   └── create.ts                 # [NEW] 共享任务创建助手：接收 trigger、objective、definition，负责 Task insert、工作区、技能快照、session 初始化；供 RouterTools 与 App 控制台创建路径复用。
│   ├── router/
│   │   └── tools.ts                  # [MODIFY] 删除私有 createTaskRecord 实现，改为调用 tasks/create.ts 的共享助手；startTask 的去重语义保持不变。
│   ├── storage/repos/
│   │   └── inbox.ts                  # [MODIFY] 新增 retarget(triggerId, fromTarget, toTarget) 方法，返回受影响行数；仅改 pending/execute 的 router item，避免影响 observe 或已完成项。
│   ├── app.ts                        # [MODIFY] 新增 createConsoleGoal(text)：提交 Ingress → 选默认定义 → 事务内创建 Task、加线程订阅、改投 inbox → 返回 IngressResult 与 taskId；重复或忽略的 ingress 直接返回，不建任务。
│   └── api/server.ts                 # [MODIFY] POST /api/tasks 改为 await createConsoleGoal；text 增加 trim 校验；响应包含 taskId；保留 void pump()。
├── frontend/src/
│   └── api.ts                        # [MODIFY] IngressResult 增加可选 taskId?: string，使前端类型与后端契约一致；submitRequest 无需改流程。
├── backend/test/
│   └── tasks-api.test.ts             # [NEW] 使用 temporaryStore + App.create({legacyLlm:null}) 模拟未配置模型；断言 POST 后存在 pending Task、inbox 指向该 Task、Router startTask 复用不重复、空文本 400。
├── e2e/
│   ├── app.spec.ts                   # [MODIFY] “queues a new goal”用例在 toast 后断言 .task-row 包含“Write e2e tests”。
│   └── mocks/aichat-state.ts         # [MODIFY] ChatState.createTask 返回值增加 taskId，与真实 API 契约对齐。
```

## Key Code Structures

```ts
// backend/src/app.ts
export type ConsoleGoalResult = IngressResult & { taskId?: string };

// backend/src/tasks/create.ts
export interface CreateTaskForTriggerInput {
  store: Store;
  paths: DataPaths;
  workspaces: WorkspaceManager;
  trigger: { id: string; threadId: string | null; actorId: string | null };
  objective: string;
  definition: WorkerDefinitionSpec;
  ownerId?: string;
}
```

## Agent Extensions

### SubAgent

- **code-explorer**
- Purpose: 实施前复核 `POST /api/tasks → submitConsole → Ingress → RouterTools → WorkerLoop` 的精确调用链，以及 inbox 改投对 `findTaskForTrigger()` 的影响面。
- Expected outcome: 给出最终需改文件、函数和行号清单，确认不会破坏 Feishu/webhook/定时任务/任务追问路径。