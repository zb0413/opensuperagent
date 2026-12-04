---
name: worker-handoff-via-router
overview: 将 worker 间任务交接统一改造为经现有 Router 分派，新增通用交接框架并迁移现有 requirements-analysis→coding 链路，同时为 Task 增加来源血缘字段、保留 journal/toolActions 过程留痕，实现任务来源可追溯。
todos:
  - id: verify-insertion-points
    content: 使用 [subagent:code-explorer] 复核交接、Router、Task 字段与前端展示的所有插入点
    status: completed
  - id: add-task-lineage
    content: 使用 [skill:lsp-code-analysis] 分析并新增 Task 血缘字段，同步双 Prisma schema 与 client
    status: completed
    dependencies:
      - verify-insertion-points
  - id: build-handoff-service
    content: 新增 HandoffService：交接请求转 trigger 入 router inbox，含校验、幂等、留痕
    status: completed
    dependencies:
      - add-task-lineage
  - id: router-handoff-dispatch
    content: 增强 Router prompt 与 start_task 透传血缘，Worker 经 _submit_result 发起交接并接线
    status: completed
    dependencies:
      - build-handoff-service
  - id: migrate-api-flow
    content: 迁移 handoff API 与 requirements→coding 链路到 HandoffService，调整响应语义
    status: completed
    dependencies:
      - router-handoff-dispatch
  - id: frontend-traceability
    content: 前端展示来源血缘、交接链路与 router trace 交接边
    status: completed
    dependencies:
      - migrate-api-flow
  - id: tests-and-verification
    content: 新增/更新交接、血缘、端到端与前端测试并运行验证
    status: completed
    dependencies:
      - frontend-traceability
---

## 用户要求

将 worker 间任务交接模式统一改为通过现有本地 Router 进行分发，保留完整过程留痕，并让任务来源关系可追溯。

## 产品概述

当前系统只存在一条硬编码交接链路（requirements-analysis 完成任务后经用户确认，由 API 直接创建 coding Task），该过程绕过 Router 且 Task 不记录来源。改造后，所有 worker→worker 交接都作为带交接语义的 trigger 进入 Router 入站队列，由 Router 统一分派；每一步都留存 journal/toolActions 事件，Task 本身携带血缘字段，可回答"这个任务由谁交接而来、属于哪条追溯链"。

## 核心功能

- 通用交接框架：任意启用 worker 可经 Router 交接给任意启用 worker，不再局限于 requirements-analysis → coding。
- 经 Router 分发：交接请求转为 trigger 进入 router inbox，由 RouterLoop 调 start_task 创建下游 Task，与用户请求走同一条入站路径。
- 过程留痕：handoff 请求、Router 决策、Task 创建各阶段写入 journal 与 toolActions，携带来源与 trace 信息。
- 来源可追溯：Task 增加 sourceTaskId / parentTaskId / traceId，支持按追溯链查询与展示。
- 幂等与安全：重复交接不产生重复任务；目标 worker 必须在白名单；大文档按阈值内联或复制到目标工作区。
- 迁移现有链路：requirements → coding 的确认后交接改为经 Router 分发，前端展示来源血缘与交接链路。

## 技术栈选型

沿用现有工程，不引入新框架：

- 后端：TypeScript ESM、Node ≥22.19、Prisma（SQLite + PostgreSQL 双 schema）、zod、node:test + tsx。
- 复用组件：Ingress / Inbox / RouterLoop / RouterTools / EventBus+Journal / ToolAction / WorkspaceManager / DeliveryService。
- 前端：React + Vite + TypeScript，复用 RouterTrace / Details / FlowCanvas。
- 调度：App.pump() 每 400ms 驱动 routerLoop.tick()，交接为异步分派。

## 实现策略

核心思路："交接即 trigger"。worker 或 API 不直接建 Task，而是提交一个带 handoff 语义的 trigger 落入 router inbox；RouterLoop 像处理用户请求一样，用 start_task 分派并创建下游 Task；血缘字段沿创建链路注入 Task，过程事件写入 journal/toolActions。

关键决策与权衡：

1. 复用现有 LLM Router（而非新建确定性 router）：满足"统一通过本地 router"，但分派是异步的（经 pump）。因此 POST /api/tasks/:id/handoff 的同步响应语义需从 {taskId,created} 调整为 {triggerId,traceId,status:"routed",sourceTaskId}，前端按 traceId 轮询新任务。这是主要行为变化，需同步更新前端跳转与测试。
2. worker 发起交接采用在 _submit_result 结果中增加可选 handoff 指令，而非新增独立工具：保持"worker 只有结果入口"的既有约束，不必修改每个 YAML 的 tools；代价是交接意图靠 result 字段与 prompt 指引表达。
3. 血缘落在 Task 列而非独立 HandoffRecord 表（对应用户选择）：查询简单；以 (traceId)、(parentTaskId) 索引支撑追溯查询；全过程细节仍由 journal 承载。
4. 幂等三层防护：HandoffService 以 handoff:{sourceTaskId}:{targetDefinition} 写 toolActions；Inbox 的 (target,triggerId) 唯一约束；start_task 现有的 findTaskForTrigger 去重。
5. 大文档沿用阈值策略：≤32KB 内联进 objective，超限写入目标 Task 工作区 docs/handoff-requirements.md，objective 携带 traceId 便于关联。

## 实现要点（执行细节）

- 血缘字段语义：parentTaskId = 直接上游交接任务；sourceTaskId = 追溯链源头任务（单级时等于 parentTaskId）；traceId = 整条链唯一 ID。根任务 traceId 取自身 id，sourceTaskId/parentTaskId 为空。
- 两套 Prisma schema（backend/prisma/sqlite/schema.prisma、backend/prisma/postgresql/schema.prisma）的 Task model 同步加列与索引，重新生成 src/generated 与 dist/generated client；注意 SQLite/PostgreSQL 兼容。
- ToolAction 以 (sessionId,toolCallId) 为主键；交接幂等键沿用 sessionId=sourceTaskId 的写法，与现有 handoff 幂等兼容。
- handoff 作为内部 source：在 App 的 sourceAllowed 谓词中放行 "handoff"（类似 github/feishu 特判），并在 config.ts 默认 sources 与 config.yaml/config.example.yaml 注明，避免因 sources 白名单被 ignore。
- formatRouterBatch / ROUTER_SYSTEM_PROMPT 需暴露 handoff trigger 的 payload（sourceTaskId、目标提示、artifact 摘要、traceId），并明确"保留显式目标选择"；journal 的 tool/prompt 事件继续按 runId 关联，ConsoleView.routerRun 无需改结构即可复用。
- 性能：HandoffService 只做一次 artifact 读取/复制；pump 内不做同步大文件 I/O；新增 listByTraceId 用单查询批量取链上任务，避免 N+1；日志只记录 taskId/definitionId/artifact 类型与大小，不打印文档正文。

## 架构设计

```mermaid
flowchart LR
    W[Worker 完成结果含 handoff 指令] --> H[HandoffService.requestHandoff]
    U[用户确认调用 handoff API] --> H
    H -->|校验/幂等/artifact 处理/journal handoff.requested| T[Trigger source=handoff payload 带血缘]
    T --> I[Inbox target=router]
    I --> R[RouterLoop.tick LLM 会话]
    R -->|start_task 携带 sourceTaskId/parentTaskId/traceId| RT[RouterTools.startTask]
    RT --> C[createTaskForTrigger 写入血缘列]
    C --> J[journal/toolActions 过程留痕]
    J --> F[前端按 traceId 展示来源与交接链]
```

## 目录结构

```text
d:/my_git/opensuperagent/
├── backend/
│   ├── src/
│   │   ├── types.ts                       # [MODIFY] Task 增加 sourceTaskId/parentTaskId/traceId/handoffTriggerId；新增 HandoffRequest、HandoffDirective 类型；扩展 TaskResult 结果协议中的可选 handoff 指令。
│   │   ├── handoff/
│   │   │   └── index.ts                   # [NEW] HandoffService：requestHandoff() 统一入口。校验源任务与目标 worker 白名单、幂等键、artifact 内联或复制、创建 source=handoff 的 trigger 并投递 router inbox、emit journal handoff.requested/created 事件、返回 triggerId/traceId。
│   │   ├── storage/repos/tasks.ts         # [MODIFY] mapTask/insert 支持血缘列；新增 listByTraceId 批量查询追溯链。
│   │   ├── tasks/create.ts                # [MODIFY] CreateTaskForTriggerInput 增加可选血缘字段并透传到 TaskRepo.insert。
│   │   ├── router/tools.ts                # [MODIFY] startTask 入参增加可选 sourceTaskId/parentTaskId/traceId，透传 createTaskForTrigger。
│   │   ├── llm/tools-router.ts            # [MODIFY] start_task schema 与 executeRouterTool 分发增加可选血缘字段。
│   │   ├── router/prompts.ts              # [MODIFY] ROUTER_SYSTEM_PROMPT 增加 handoff trigger 处理规则；formatRouterBatch 展示交接来源、目标提示、artifact 摘要、traceId。
│   │   ├── worker/commands.ts             # [MODIFY] RESULT_SCHEMA/parseResult/help 增加可选 handoff 指令字段并执行透传。
│   │   ├── worker/controls.ts             # [MODIFY] submitResult 接收 handoff 指令，任务完成后回调 HandoffService 发起交接并记录 journal。
│   │   ├── app.ts                         # [MODIFY] 实例化并注入 HandoffService；放行 handoff source；createHandoffTask 改为委托 HandoffService；WorkerControls 注入交接回调。
│   │   ├── api/server.ts                  # [MODIFY] POST /api/tasks/:id/handoff 调用 HandoffService，响应改为 triggerId/traceId/status/sourceTaskId；新增按 traceId 查询链上任务端点（如复用现有列表过滤）。
│   │   └── api/console-view.ts            # [MODIFY] taskFlow/routerRun 返回血缘字段与 handoff 交接边，供前端展示。
│   ├── prisma/sqlite/schema.prisma        # [MODIFY] Task model 增加 source_task_id/parent_task_id/trace_id/handoff_trigger_id 列与索引。
│   ├── prisma/postgresql/schema.prisma    # [MODIFY] 同上，字段类型与 SQLite 保持一致。
│   ├── config.ts                          # [MODIFY] 默认 sources 增加 handoff；HandoffRequest 相关配置校验（如 artifact 内联阈值可选配置）。
│   ├── config.yaml / config.example.yaml  # [MODIFY] sources 注释补充 handoff 内部来源说明。
│   └── test/
│       ├── handoff-service.test.ts        # [NEW] 通用交接：校验、幂等、白名单禁用、大文档复制、血缘写入、journal 事件。
│       ├── tasks-api.test.ts              # [MODIFY] handoff 端点新响应语义、重复请求、非法源、缺 artifact、目标禁用。
│       ├── flow.test.ts                   # [MODIFY] requirements→确认→router 分派→coding 的端到端流程与血缘断言。
│       ├── router-trace.test.ts           # [MODIFY] router run 中交接 tool 参数与 traceId 关联。
│       └── worker-result.test.ts          # [MODIFY] _submit_result 带 handoff 指令触发交接与留痕。
├── frontend/src/
│   ├── api.ts                             # [MODIFY] Task 类型增加血缘字段；handoff API 响应类型；交接边类型。
│   ├── lib/router-trace.ts                # [MODIFY] recordedRoutes 兼容 handoff 来源边，新增 handoff 路由结果判定。
│   ├── components/RouterTrace.tsx         # [MODIFY] 展示交接触发与来源任务标签。
│   ├── components/Details.tsx             # [MODIFY] 任务详情展示 sourceTaskId/parentTaskId/traceId 与来源跳转。
│   ├── components/FlowCanvas.tsx          # [MODIFY] 流程图用血缘关系绘制 worker 间接力边。
│   └── locales/en.ts / zh.ts / en-data.ts # [MODIFY] 交接状态、来源标签、链路文案翻译。
```

## 关键代码结构

```ts
// Task 血缘字段（追加到 backend/src/types.ts 的 Task）
interface TaskLineageFields {
  sourceTaskId: string | null;   // 追溯链源头任务
  parentTaskId: string | null;   // 直接上游交接任务
  traceId: string;               // 链唯一标识，根任务取自身 id
  handoffTriggerId: string | null;
}

// HandoffService 统一入口契约（backend/src/handoff/index.ts）
interface HandoffRequest {
  sourceTaskId: string;
  targetDefinition?: string;
  objective?: string;
  artifactIndex?: number;
  artifactTypes?: string[];
  initiatedBy: "api" | "worker";
  traceId?: string;
}

// _submit_result 结果中的可选交接指令（RESULT_SCHEMA）
interface HandoffDirective {
  targetDefinition?: string;
  objective?: string;
  artifactTypes?: string[];
}
```

## Agent Extensions

### SubAgent

- **code-explorer**
- Purpose: 实施前复核 HandoffService、血缘字段、Router prompt/tool schema、Worker 结果协议与前端展示的所有精确插入点及调用链。
- Expected outcome: 输出每个待改文件的准确路径、现有模式与最小改动建议，避免遗漏迁移点。

### Skill

- **lsp-code-analysis**
- Purpose: 为 Task 新增血缘字段做引用与构造点的影响分析，定位所有 Task 构造、map、序列化位置。
- Expected outcome: 给出完整调用点与潜在回归清单，确保双 schema 与 repo 改动一致。