---
name: waiting-tasks-confirm-and-forward
overview: 将 WaitingTasks 页面的“转交(handoff)”改为“确认并转交(confirm and forward)”：先通过新增确认接口把 waiting 任务置为 completed，再把任务 handoff 到用户所选团队，消除当前两次 handoff 产生重复下游任务的问题。
todos:
  - id: backend-confirm-endpoint
    content: 在 app.ts 新增 confirmTask 与 server.ts 新增 POST /api/tasks/:id/confirm，实现幂等完成状态转换与工作区收尾
    status: completed
  - id: frontend-api-confirm
    content: 在 api.ts 新增 confirmTask 客户端方法
    status: completed
    dependencies:
      - backend-confirm-endpoint
  - id: frontend-confirm-forward
    content: 改造 WaitingTasksPage.submitHandoff 为先确认再向所选团队转发并透传元数据
    status: completed
    dependencies:
      - frontend-api-confirm
  - id: i18n-confirm-forward
    content: 更新 zh.ts 与 en.ts 中 waiting.handoff 系列文案为确认并转发
    status: completed
    dependencies:
      - frontend-confirm-forward
  - id: backend-confirm-tests
    content: 在 handoff-service.test.ts 增加确认幂等、状态校验及单一下游任务测试并运行 typecheck
    status: completed
    dependencies:
      - backend-confirm-endpoint
---

## 产品概述

在 WaitingTasks 页面把原来的“转交(handoff)”操作升级为“确认并转发(confirm and forward)”。用户选择一个接收团队后，系统先把当前任务标记为完成(completed)，再将该任务转发到所选团队，只生成一条指向所选团队的下游任务，消除原先两次 handoff 造成重复下游任务的问题。

## 核心功能

- 页面操作入口与弹窗文案由“转交 / Hand off”改为“确认并转发 / Confirm and forward”，提示语说明“先完成原任务，再转发到所选团队”。
- 点击确认后，先调用确认接口把 waiting 任务转为 completed 并完成工作区收尾，具备幂等性（已 completed 时直接成功；非 waiting/completed 状态返回明确错误）。
- 再以用户所选团队的 triage worker 为目标执行一次 handoff，保留原延迟指令中的 objective 与 artifactIndex 等元数据。
- 保留页面正文中已有的“确认并转交”按钮及其原有流程，不做改动。
- 增加后端测试覆盖“先完成再转发”的顺序、幂等性与状态校验。

## 技术栈

- 沿用现有栈：前端 React 19 + TypeScript + Vite + Tailwind CSS，项目内 Button 与 Phosphor 图标；后端 Node.js 22 + TypeScript + 原生 HTTP API + Prisma；测试 `tsx --test`，校验根 `typecheck` 与前端 `oxlint`。
- 不引入新依赖、不新增架构模式。

## 实现思路

新增一个独立的“确认”接口，把“置为 completed”显式暴露为一步；前端 `submitHandoff` 先调用确认接口，再以所选团队为目标调用现有 handoff 接口。这样严格满足“先 complete 再 handoff”，且第二次 handoff 以 completed 源任务走正常路由分支，只产生一条下游任务。

关键决策与权衡：

1. 不复用单次 `api.handoff(activeId, { targetDefinition })`：后端 `HandoffService.requestHandoff` 在 `canConfirm` 分支中是先创建路由触发器再转 completed，顺序与需求相反，且无法表达“先完成、后转发”的显式语义，因此新增确认步骤。
2. 不改动 `HandoffService` 既有的 `canConfirm` 顺序：该逻辑同时被页面正文的 `confirm()` 按钮与 worker 延迟指令使用，改动会扩大影响面；新增接口可把变更限制在 WaitingTasks 的团队转发路径。
3. 复用 `store.tasks.transition(id, "waiting", "completed")`：只改状态与 `updatedAt`，保留 `result` 中的 questions、answers、handoff 指令与 artifacts。复用 `goalWorkspaces.finalize(id, "completed")` 完成工作区收尾；其 `finalizeLocked` 在检测到 handoff 子任务尚未创建时会延时合并，因此在创建 handoff 之前先 finalize 是安全的。
4. 后端 handoff 对 completed 源任务不会读取 `deferred` 元数据，因此前端在第二次调用时把 `selected.result.handoff.objective` 与 `artifactIndex` 显式传入；`artifactTypes` 仍由后端从 `source.result` 读取，不丢失 requirements-document 判定。
5. 确认接口幂等：completed 直接返回成功；其他非 waiting 状态返回 409，避免误操作把 active 任务强制结束。

## 性能与可靠性

- 每轮操作由 2 次 handoff 降为 1 次确认加 1 次 handoff，减少一次 trigger、inbox 记录与 journal 事件写入，避免重复下游任务。
- `submitHandoff` 开头把 `activeId` 与 `selected.result.handoff` 存入局部常量，避免确认后 overview 刷新、任务从 `queueTasks` 消失导致后续调用取不到值；并发由现有 `handoffSubmitting` 状态控制。
- 通过 `try/catch` 在任一步失败时 `notify` 错误并释放 loading；确认已成功但 handoff 失败时任务处于 completed，用户重试会走幂等确认，不会重复置状态。

## 实现要点

- 后端 `app.ts` 新增 `confirmTask(taskId)`：加载任务，completed 直接返回；非 waiting 抛 `HttpError(409)`；`transition("waiting","completed")` 成功后调用 `goalWorkspaces.finalize(taskId, "completed")`，并 `events.emit({ scope: taskId, kind: "task.confirmed", summary, payload })`，返回更新后的 Task。
- 后端 `server.ts` 在现有 `/api/tasks/:id/handoff` 路由附近新增 `POST /api/tasks/:id/confirm`，调用 `app.confirmTask`，`void this.app.pump()` 后返回结果。
- 前端 `api.ts` 在 `api` 对象内、`handoff` 附近新增 `confirmTask`。
- 前端 `WaitingTasksPage.tsx` 的 `submitHandoff` 改为：解析 team 与 `targetId`、`deferred` 后，`await api.confirmTask(targetId)`，再 `await api.handoff(targetId, { targetDefinition: team.definitionId, ...(deferred.objective ? { objective: deferred.objective } : {}), ...(typeof deferred.artifactIndex === "number" ? { artifactIndex: deferred.artifactIndex } : {}) })`，成功提示改用现有 `waiting.handoffSubmitted`。
- i18n 只改文案值不改 key：`waiting.handoff` 改为“确认并转发 / Confirm and forward”，`waiting.handoffConfirm` 同步；`waiting.handoffTitle`、`waiting.handoffHint`、`waiting.handoffSubmitting` 补充“先完成原任务再转发”的语义。

## 架构设计

变更局限在“前端页面/API 客户端 -> 后端 HTTP 路由 -> App 业务层 -> storage 与 workspace 收尾”这一既有链路，不引入新层。

```mermaid
sequenceDiagram
    participant UI as WaitingTasksPage
    participant API as frontend api
    participant S as backend server.ts
    participant A as App.confirmTask
    participant H as HandoffService
    UI->>API: confirmTask(id)
    API->>S: POST /api/tasks/:id/confirm
    S->>A: confirmTask(id)
    A->>A: transition waiting -> completed
    A->>A: goalWorkspaces.finalize(completed)
    A-->>UI: task (confirmed)
    UI->>API: handoff(id, targetDefinition, deferred metadata)
    API->>S: POST /api/tasks/:id/handoff
    S->>H: requestHandoff(completed source)
    H-->>UI: routed to selected team (single child task)
```

## 目录结构

```
d:/my_git/opensuperagent/
├── backend/
│   ├── src/
│   │   ├── app.ts                     # [MODIFY] 新增 confirmTask(taskId)：幂等校验、waiting->completed 状态转换、调用 goalWorkspaces.finalize、发出 task.confirmed journal 事件、返回 Task；复用现有 HttpError 与 events.emit 模式。
│   │   └── api/server.ts              # [MODIFY] 在 /api/tasks/:id/handoff 附近新增 POST /api/tasks/:id/confirm 路由，调用 app.confirmTask 并触发 pump。
│   └── test/
│       └── handoff-service.test.ts    # [MODIFY] 新增测试：confirmTask 将 waiting 转 completed 且保留 result.handoff/answers；重复调用幂等；对 active 任务返回冲突错误；随后 requestHandoff 以指定 team 只生成一条下游任务。
└── frontend/src/
    ├── api.ts                         # [MODIFY] 在 api 对象内新增 confirmTask(id) 调用 POST /api/tasks/:id/confirm，返回 Task。
    ├── pages/WaitingTasksPage.tsx     # [MODIFY] submitHandoff 改为先确认后转发：缓存 activeId 与 deferred，调用 confirmTask，再以 team.definitionId 调用 handoff 并透传 objective/artifactIndex；保留 loading 与错误提示。
    └── locales/
        ├── zh.ts                      # [MODIFY] 更新 waiting.handoff、handoffTitle、handoffHint、handoffSubmitting、handoffConfirm 文案为“确认并转发/先完成原任务再转发”。
        └── en.ts                      # [MODIFY] 对应英文文案改为 Confirm and forward，并说明原任务先标记为 completed。
```

## 关键代码结构

`POST /api/tasks/:id/confirm` 的契约（前端客户端与后端路由需一致）：

- 请求体：空 JSON 对象。
- 响应：更新后的 `Task`（`status` 为 `completed`）。
- 错误：404 任务不存在；409 任务状态非 waiting 且非 completed。

前端第二次 handoff 的 body 形状：

```
{
  targetDefinition: team.definitionId,
  objective?: string,       // 来自 selected.result.handoff.objective
  artifactIndex?: number    // 来自 selected.result.handoff.artifactIndex
}
```