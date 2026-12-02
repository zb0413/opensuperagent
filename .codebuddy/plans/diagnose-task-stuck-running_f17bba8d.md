---
name: diagnose-task-stuck-running
overview: 排查并修复任务长期停留在 Running（后端 active）、前端无新反馈的问题：厘清状态流转与事件推送链路，补齐静默失败与卡死兜底，并加回归验证。
todos:
  - id: diagnose-stall-paths
    content: 使用 [subagent:code-explorer] 复核卡死路径并复现 active 无反馈
    status: completed
  - id: add-worker-diagnostics
    content: 补齐 Worker 与 submitResult 的停滞诊断事件
    status: completed
    dependencies:
      - diagnose-stall-paths
  - id: extend-supervisor-watchdog
    content: 扩展 Supervisor 与 Watchdog 覆盖 active 停滞
    status: completed
    dependencies:
      - diagnose-stall-paths
  - id: fix-feedback-channel
    content: 完善 SSE 状态推送与带 token 订阅
    status: completed
    dependencies:
      - diagnose-stall-paths
  - id: verify-regressions
    content: 补充回归测试并运行 typecheck 与测试验证
    status: completed
    dependencies:
      - add-worker-diagnostics
      - extend-supervisor-watchdog
      - fix-feedback-channel
---

## 用户要求

排查并修复任务一直显示为 Running、但前端没有新反馈的问题。当前问题中任务并未出现可见进展，也没有明确的成功、失败或等待输入提示。

## 产品概述

任务详情页和任务列表需要准确反映任务执行状态；当任务卡住、执行被拒绝、Run 被中断或等待外部操作时，用户应能看到明确原因，而不是长期停留在 Running。

## 核心功能

- 定位任务状态卡在 Running 的主要路径，包括 Run 未完成、结果提交被拒绝、失败收尾被跳过、后台操作阻塞、Watchdog 未覆盖等。
- 为阻塞和异常路径提供任务可见反馈，说明当前等待原因或失败原因。
- 让已完成、失败、等待输入等状态变化及时反映到前端。
- 补充回归测试，确保修复后不会误改正常任务流转。

## 技术栈

- 后端：Node.js 22.19+、TypeScript、Prisma、SQLite、Node 内置 test runner。
- 前端：React、TypeScript、Vite、SSE 轮询混合刷新。
- 验证命令：`npm run typecheck`、`npm test`、`npm run test:e2e`。

## 实现思路

不修改 `TaskStatus` 和现有状态机语义；后端没有字面量 `running`，前端 Running 实际对应 `active`。本次以“active 长时间无进展且无可见事件”为问题对象，沿用现有 `EventBus` journal、任务详情轮询和 SSE 通道暴露诊断信息。

关键决策：

- 不改数据库表结构，避免状态迁移和兼容风险。
- 复用现有事件类型 `error`、`continuation`、`watchdog`，避免新增前端文案和展示逻辑。
- 在 Worker、Supervisor、Watchdog 的关键静默分支补充一次性诊断事件，而不是每 400ms 重复刷屏。
- 保留 `submitResult` 的拒绝语义；被活跃 operation 或 pending inbox 阻塞时任务继续等待，但必须给用户反馈。
- 带 token 部署当前直接关闭 SSE；改用带 Authorization 头的 `fetch` 流式读取，避免把 token 放到 URL。

性能与可靠性：

- Worker 单任务诊断为 O(1)，沿用现有 `tickAll` 的 O(openTasks) 调度。
- Watchdog 仍为 O(openTasks)，只新增 active 候选过滤，不增加轮询频率。
- 每个 Worker diagnostic key 只emit一次；建议进程内 Map 上限 1000，超出淘汰最早 key，避免长生命周期内存增长。
- SSE 全量广播 `tasks` 会增加前端刷新次数，但 `App.tsx` 已有 250ms debounce，可控制重渲染风暴。

## 实现注意事项

- `backend/src/worker/controls.ts` 需要注入 `EventBus`；`backend/src/app.ts` 是唯一构造点，需同步更新。
- `backend/src/supervisor/index.ts` 需要注入 `EventBus`；同样在 `backend/src/app.ts` 更新构造调用。
- 诊断事件只使用固定摘要和既有 redaction 约定，不输出密钥、PII 或大 payload。
- `submitResult` 的重复 toolCallId 已有幂等返回，不应重复 emit 诊断。
- `Watchdog` 对 active 任务必须排除仍有 submitted run、活跃 operation 或 pending inbox 的任务，避免把正常执行误判为停滞。
- `frontend/src/api.ts` 的 fetch SSE 必须支持取消和重连，并保持现有 `onState` 连接状态语义。

## 架构设计

```mermaid
flowchart LR
  UI[前端任务列表与详情] --> API[API Server]
  API --> App[App.pump 调度]
  App --> Worker[WorkerLoop.tick]
  Worker --> Agent[Agent Run]
  Agent --> Controls[WorkerControls.submitResult]
  App --> Supervisor[Supervisor.check]
  App --> Watchdog[WatchdogLoop.tick]
  Worker --> Bus[EventBus journal]
  Controls --> Bus
  Supervisor --> Bus
  Watchdog --> Bus
  Bus --> API
  API --> UI
```

## 目录结构

```text
d:/my_git/opensuperagent/
├── backend/src/worker/loop.ts
│   # [MODIFY] 在 tick、failRun、settleRun 的静默早退分支补充一次性任务级诊断；
│   # 覆盖活跃 operation、pending inbox、Run 失败或 aborted 但收尾被 guard 阻塞等情况。
├── backend/src/worker/controls.ts
│   # [MODIFY] 注入 EventBus；submitResult 因 operation 或 inbox 拒绝时 emit 可见诊断事件，
│   # 保持任务状态与 toolAction 幂等行为不变。
├── backend/src/app.ts
│   # [MODIFY] 向 WorkerControls 和 Supervisor 传入 this.events；不调整 pump 周期。
├── backend/src/supervisor/index.ts
│   # [MODIFY] 注入 EventBus；Run 超过 max_turn_duration 被 abort 时 emit task-scoped error。
├── backend/src/watchdog/index.ts
│   # [MODIFY] 将 stalled 候选从仅 waiting 扩展为 active 与 waiting；
│   # active 仅在无 submitted run、无活跃 operation、无 pending inbox 且超过 stall 阈值时入队。
├── backend/src/api/server.ts
│   # [MODIFY] SSE 监听中保留 journal 广播，并将 tasks 广播从事件白名单改为所有事件，
│   # 使状态变化、错误和 continuation 都能触发前端刷新。
├── frontend/src/api.ts
│   # [MODIFY] subscribeEvents 在 token 模式使用 fetch + Authorization 读取 SSE 流；
│   # 无 token 模式继续使用 EventSource；补充断线重连和清理逻辑。
├── backend/test/worker-result.test.ts
│   # [MODIFY] 验证 submitResult 被 operation 或 pending inbox 阻塞时，任务仍 open 且产生可见诊断。
├── backend/test/worker-continuation.test.ts
│   # [MODIFY] 验证 settleRun/failRun guard 下诊断只 emit 一次，operation 完成后任务可继续收尾。
├── backend/test/watchdog.test.ts
│   # [MODIFY] 验证 active 停滞任务会被 Watchdog 捕获，活跃 run 或 operation 的 active 任务不会误报。
├── backend/test/supervisor.test.ts
│   # [NEW] 验证 Run 超时 abort 后任务级可见事件存在，且不直接改写任务终态。
└── backend/test/tasks-api.test.ts

# [MODIFY] 验证 SSE 对状态相关事件广播 tasks，并验证 admin token 下 /api/events 可通过 Authorization 订阅。

## Agent Extensions

### SubAgent

- **code-explorer**
- Purpose: 复核任务从创建、active 切换、Run 提交、结果提交、事件广播到前端展示的完整链路，确认静默分支。
- Expected outcome: 形成可验证的根因清单和精确修改点，避免基于猜测改动状态机。