---
name: fix-console-goal-router-first
overview: 修复控制台 New goal 绕过 Router 直投 Worker 的问题：撤销 createConsoleGoal 的同步建 Task 与 inbox 改投，恢复 Router 先行（start_task 决定 Worker 并创建任务），同步更新后端/E2E 测试与类型，不改动运行时 SQLite 历史数据。
todos:
  - id: verify-impact
    content: 用 [subagent:code-explorer] 复核 New goal 调用链与影响面
    status: completed
  - id: restore-router-first
    content: 移除 App 同步建任务与 inbox 改投，API 改为 submitConsole
    status: completed
    dependencies:
      - verify-impact
  - id: clean-contract
    content: 清理 IngressResult.taskId、retarget 与无用导入
    status: completed
    dependencies:
      - restore-router-first
  - id: update-backend-tests
    content: 重写 tasks-api 测试覆盖 router 入队与 start_task 建任务
    status: completed
    dependencies:
      - restore-router-first
  - id: update-e2e
    content: 调整 mock 与 app.spec，不再期待即时任务行
    status: completed
    dependencies:
      - restore-router-first
  - id: verify
    content: 运行 typecheck、后端测试与相关 E2E 验证
    status: completed
    dependencies:
      - update-backend-tests
      - update-e2e
---

## 用户要求

- 调查并修复 `task_2526aac7a2c24124` 未经过 Router 而直接分配给 Worker 的问题。
- 已确认根因：控制台 New goal 提交后同步创建可见任务，并把本应进入 Router 的 inbox 项改投给该任务，导致 Router LLM 从未参与决策。
- 用户确认修复方向：恢复 Router 先行；New goal 只提交到 Router，Worker 由 Router 决策后再创建任务，放弃“提交即见任务”行为。
- 用户确认范围：只改代码和测试，不修改 `~/.opensuperagent/state.sqlite` 中的历史数据。

## 产品概述

控制台提交新目标后，目标先进入路由队列；由 Router 判断目标应交给哪个 Worker，并在决策后创建任务与执行收件箱。用户不会在提交瞬间看到任务行，Router 完成派发后再可见。

## 核心功能

- New goal 提交后仅入队，不直接创建任务、不直接绑定 Worker。
- Router 决策后通过既有派发工具创建任务并进入 Worker 执行链路。
- 保留 Ingress 去重、来源校验、事件记录和任务追问等其他入口行为。
- 更新后端与 E2E 测试断言，防止直投路径回归。

## 技术栈

- 后端：Node.js + TypeScript ESM，自建 `node:http` API，Prisma/SQLite 仓储层。
- 前端：React + TypeScript + Vite，仅调整 API 类型与 E2E 断言，不改视觉设计。
- 测试：Node 内置 test runner（`tsx --test`）、Playwright E2E、`npm run typecheck`。

## 实现方案

策略：撤销“同步建 Task + inbox 改投”的引导路径，让 `POST /api/tasks` 回归普通 Ingress 提交。

关键决策：

1. `Ingress.accept()` 已是统一入口，`decideRoute()` 对新 console thread 返回 `router`；复用它即可恢复 Router 先行，无需新增路由逻辑。
2. `RouterTools.startTask()` 已有完整建任务、建 session、写 inbox 与幂等逻辑；继续由 Router 决定 Worker，避免两套创建逻辑分叉。
3. 删除不再使用的 `InboxRepo.retarget()` 与 `IngressResult.taskId` 契约，减少误导性死代码。
4. 保留 `POST /api/tasks` 对 `workingDir` 的解析/校验以维持 API 兼容，但它不再参与建任务；不改动前端工作目录输入，避免额外 UI 变更。
5. 未采用“先建占位任务再等 Router 绑定 Worker”的方案：该方案需要新增状态/字段并改动 WorkerLoop 与任务视图，代价远高于本次修复。

性能与复杂度：每次提交减少一次 Task insert、工作区初始化和 inbox 更新，路径为 O(1)，无 N+1 或额外轮询。

## 实现注意

- 只改控制台 New goal 路径；不要改动 `POST /api/tasks/:id/messages` 的 `taskId` 直投、thread 订阅、Feishu/webhook/scheduler、handoff `autoDispatch` 与 watchdog 恢复逻辑。
- `submitConsole()` 已通过 `events.emit()` 写入 ingress journal；修复后 journal 只应出现 `decision.kind="router"`，不再出现 `taskCreated:true`。
- 保持 Ingress 的 externalId 去重、source 白名单、payload 写入和 preview 截断逻辑不变。
- 不写数据库迁移，不触碰运行时 SQLite；历史任务保持原样。
- 删除无用导入后运行 typecheck，避免残留 `createTaskForTrigger`、`HttpError` 等未使用引用。

## 架构设计

```mermaid
flowchart LR
  A[New goal 提交] --> B[POST /api/tasks]
  B --> C[App.submitConsole]
  C --> D[Ingress.accept]
  D --> E[decideRoute: router]
  E --> F[(router inbox pending)]
  F --> G[RouterLoop]
  G --> H[RouterTools.startTask]
  H --> I[(task inbox pending)]
  I --> J[WorkerLoop]
```

## 目录结构

```text
d:/my_git/opensuperagent/
├── backend/src/
│   ├── app.ts                       # [MODIFY] 删除 createConsoleGoal 与 ConsoleGoalResult；New goal 仅调用 submitConsole；移除 createTaskForTrigger、HttpError 等仅服务于直投路径的导入。
│   ├── api/server.ts                # [MODIFY] POST /api/tasks 改为调用 app.submitConsole({ text })；保留空文本与 workingDir 校验；不再返回 taskId。
│   └── storage/repos/inbox.ts       # [MODIFY] 删除已无调用方的 retarget()；保留 findByTargetTrigger() 等仍被 insertOrGet 与测试使用的能力。
├── frontend/src/
│   └── api.ts                       # [MODIFY] 从 IngressResult 移除可选 taskId 字段，避免前端契约继续暗示“提交即建任务”。
├── backend/test/
│   └── tasks-api.test.ts            # [MODIFY] 重写 goalHarness 相关断言：提交后任务数为 0、router inbox 为 1、无 taskCreated 事件；补充 RouterTools.startTask 从该 trigger 创建任务的回归测试；保留空文本/非法 workingDir 校验。
├── e2e/
│   ├── mocks/aichat-state.ts        # [MODIFY] 新增 queueGoal(text) 只返回 trigger、不创建 Task；保留 createTask(text) 供其他用例 seed 使用。
│   ├── fixtures.ts                  # [MODIFY] POST /api/tasks mock 改调 queueGoal(text)，使 E2E 模拟 Router 先行行为。
│   └── app.spec.ts                  # [MODIFY] “queues a new goal” 用例保留 toast 与请求体断言，改为断言任务列表不立即出现该目标。
└── frontend/src/App.tsx             # [无需修改] 当前未读取 submitRequest 返回的 taskId，行为随后端契约自然变化。
```

## 关键代码结构

无需新增接口；改动集中在删除 `App.createConsoleGoal()` 与收缩 `IngressResult.taskId` 契约。

## Agent Extensions

### SubAgent

- **code-explorer**
- Purpose: 实施前复核 `POST /api/tasks → submitConsole → Ingress → RouterTools.startTask → WorkerLoop` 的影响面，确认无遗漏调用点。
- Expected outcome: 输出需修改文件、函数与断言清单，并确认 Feishu/webhook/scheduler/任务追问/handoff 路径不受影响。