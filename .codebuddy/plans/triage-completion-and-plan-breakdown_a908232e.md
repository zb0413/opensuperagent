---
name: triage-completion-and-plan-breakdown
overview: 在 team 内建立"worker 执行完成后通知 triage、由 triage 判断整体任务是否结束"的后端代码机制，并把该分工写入 triage 的系统提示词；同时将 plan worker 收敛为只做任务分解、不编码。
---

## 用户需求

在 team 内调整职责分工，并把该分工落到提示词与代码中：triage 负责「任务分发」和「判断整体任务是否结束」，worker 只负责「执行」，执行结束后通知 triage；plan worker 只负责分解任务，不编码。

## 产品概述

团队协作用于任务的分发、执行与收尾。改动后：triage 成为每个 trace 的调度与收尾中枢；worker 完成即回报；plan 退化为纯任务拆解角色，产出有序开发任务清单后即结束，把实现交给执行型 worker。

## 核心功能

- triage 的系统提示词明确两项职责：按阶段分发任务；收到 worker 完成通知后判断整体任务是否结束，未结束则派发下一阶段，已结束则正常收尾。
- worker 执行结束后由新增的后端代码机制自动通知同一 trace 的 triage（新增专门的完成通知逻辑、关系类型与完成判定状态，而非仅在提示词里用现有 handoff 约定）。
- 完成判定包含两层：后端确定性汇总 trace 内任务状态；triage 结合任务清单/验收标准做最终判断。
- plan 仅读取已确认需求并写出 `docs/development-tasks.md`（目标、涉及文件、验收标准、依赖、风险），附产物后提交结果；不修改产品代码、不跑测试。
- 防环路与幂等：triage 自身完成不触发通知；每个 worker 任务仅产生一次完成通知；未知关系类型保持原 handoff 行为兼容。

## Tech Stack Selection

沿用现有栈：Node.js + TypeScript ESM 后端、Zod 配置校验、YAML team pack 定义、Prisma/SQLite 状态库、Ingress/Inbox/Trigger、HandoffService、RouterTools、Vitest。worker 定义与 `development-task-breakdown` 技能仍以 YAML/Markdown 为主。不引入新依赖、不改框架。

## Implementation Approach

采用「以 triage 为中心的星型链路」：worker 只执行；`WorkerControls.submitResult` 在任务进入终态后，通过新增回调调用一个完成通知服务，该服务用现有 `source=handoff` + `forceRouter` + `autoDispatch` 路径，向本 team 的 triage 派发一条 `relationKind=worker_completion` 的通知任务（同 trace、带确定性完成快照）。Router 识别该关系类型后跳过重新分类、确定性创建新的 triage 任务；triage 依据提示词读取完成快照与任务清单，决定继续派发下一个 worker 或判定整体结束。

关键决策与权衡：

- 新增 `worker_completion` 关系类型而非复用 `handoff`/`continue`：`continue` 会复用原 worker（目标错误），`handoff` 会让 Router LLM 重新分类；新类型可强制目标为 triage、保证 autoDispatch、并作为防自触发的判定依据。
- 采用后端自动回调而非新增 LLM 可见工具：worker 不会漏报、判定状态可靠；代价是每次 worker 结束多建一个 triage 任务，用「跳过 triage 定义」与 tool_actions 幂等键抑制放大。
- 完成判定分两层：后端提供确定性 `allWorkersDone`/失败清单（O(trace 内任务数)，有界）；triage 结合 `docs/development-tasks.md` 做验收层判断，避免纯状态判断误判需求未完成。
- plan 收紧工具集为 `_read/_write/_skill` 并关闭 shell，从工具层强制「不编码」；代价是 plan 无法顺手修代码，符合用户明确要求。
- 避免技术债：全部复用 Ingress、HandoffService、Router autoDispatch、ToolAction 幂等与 lineage，不新建通道、不改 Task 状态机。

性能与可靠性：完成通知对单次提交增加一次 `listByTraceId`（O(trace 内任务数)，通常个位数）与一次 Ingress 写入；幂等键 `handoff:${sourceTaskId}:${triageId}` 保证同一 worker 仅通知一次；错误以事件记录、不影响 worker 已提交的结果。

## Implementation Notes

- `backend/src/app.ts` 存在用户未提交改动，接线时只增量添加回调与服务实例化，禁止覆盖既有差异。
- 日志复用 `getRedactor()` 与 EventBus，事件只含 taskId/traceId/targetDefinition/reason，不输出完整 objective 或产物内容。
- 防自触发：完成通知只针对非 triage 定义且终态为 completed/failed 的任务；`waiting/needs_input` 不发通知。
- 向后兼容：未知 `relationKind` 仍按 `handoff` 处理；现有使用 `plan` 作为夹具的测试不应因工具收紧而失败（用例多自行覆盖 tools/allowShell，需回归确认）。
- 保留 `docs/development-tasks.md` 作为 plan 的唯一产物契约；triage 判断整体完成时优先读取该清单的逐项状态。
- 不触碰无关模块（goal workspace、delivery、console、前端），仅改后端与 team pack 文件。

## Architecture Design

```mermaid
flowchart TD
  W[Worker 执行任务] -->|submitResult 完成| C[WorkerControls]
  C -->|新增完成回调| N[TriageCompletionService]
  N -->|listByTraceId 汇总完成状态| S[(Storage)]
  N -->|handoff relationKind=worker_completion autoDispatch| H[HandoffService]
  H -->|Ingress source=handoff forceRouter| R[Router dispatchAutomaticHandoffs]
  R -->|新 triage Task 同 trace| T[Team Triage]
  T -->|完成快照 + development-tasks.md 判定| D{整体结束?}
  D -->|否| W2[handoff 下一阶段 Worker]
  D -->|是| E[submitResult completed 收尾]
  W2 --> W
  T -.->|triage 自身完成不通知| C
```

## Directory Structure Summary

改动集中在数据契约、完成通知服务、Router 识别、app 接线、team 提示词与测试。

```
d:/my_git/opensuperagent/backend/
├── src/
│   ├── types.ts                         # [MODIFY] HandoffRelationKind 新增 "worker_completion"；HandoffDirective/HandoffRequest 增加可选 completionNotice（traceId、workerId、outcome、summary、allWorkersDone、failedTaskIds、remainingTaskIds）。
│   ├── worker/
│   │   ├── controls.ts                  # [MODIFY] TaskSettledInput 增加 definitionId/isTriage 信息；新增 onWorkerCompletion 回调并在 submitResult 终态分支调用（独立于 onHandoff/onTaskSettled）。
│   │   └── commands.ts                  # [MODIFY] RESULT_SCHEMA 的 relationKind enum 增加 "worker_completion"；help 增加说明（系统自动通知 triage，一般无需手写）。
│   ├── triage/
│   │   ├── index.ts                     # [NEW] 导出完成通知服务，风格对齐 router/worker 的 barrel。
│   │   └── completion.ts                # [NEW] TriageCompletionService.notifyWorkerCompletion(taskId,outcome)：按 trace 找 triage（config.teams）、汇总任务状态、构造含完成快照的 handoff 并委托 HandoffService，含跳过 triage/幂等/失败事件。
│   ├── router/
│   │   ├── prompts.ts                   # [MODIFY] ROUTER_SYSTEM_PROMPT 说明 worker_completion 视为已定向的 triage 通知，不重分类、不二次改派。
│   │   └── loop.ts                      # [MODIFY] dispatchAutomaticHandoffs 对 worker_completion 保持 targetDefinition=triage、同 trace 血缘与 copyArtifactsFrom 语义；事件 kind 增加区分。
│   └── app.ts                           # [MODIFY] 实例化 TriageCompletionService，并作为 WorkerControls 的第 4 个回调接入；保留现有未提交改动。
├── teams/
│   ├── developer/
│   │   ├── definitions/dev-triage.yaml  # [MODIFY] systemPrompt 增加「判断整体任务是否结束」与「处理 worker 完成通知」章节：读取完成快照与 docs/development-tasks.md，未完则按阶段 handoff，已完则 completed 收尾；不把通知当新任务重分类。
│   │   ├── definitions/plan.yaml        # [MODIFY] 收敛为纯任务分解：description/systemPrompt 改为仅产出 docs/development-tasks.md；tools 去掉 _edit，cli.allowShell 改 false；skills 保留 development-task-breakdown，移除编码/测试相关技能引用。
│   │   └── skills/development-task-breakdown/SKILL.md # [MODIFY] 删除实现/跑测试/更新状态步骤；定义仅写清单、附产物、逐项汇报的完结标准，明确 plan 不实现代码。
│   ├── devops/definitions/devops-triage.yaml  # [MODIFY] 同步加入完成通知下「继续派发或判定整体结束」的职责段落。
│   └── requirements/definitions/requirements-triage.yaml # [MODIFY] 同步加入相同职责段落，保持三队 triage 行为一致。
└── test/
    ├── triage-completion.test.ts        # [NEW] 完成通知服务：跳过 triage、幂等、完成快照字段、失败任务处理、目标为 team triage 与 autoDispatch。
    ├── worker-result.test.ts            # [MODIFY] 增加 worker 终态触发 onWorkerCompletion 的断言。
    ├── handoff-service.test.ts          # [MODIFY] 增加 worker_completion 关系类型的路由与血缘断言（保留现有未提交改动）。
    ├── router-triage.test.ts            # [MODIFY] 新增 worker_completion 自动派发到 triage 且不重分类的场景。
    ├── worker-tools-runtime.test.ts     # [MODIFY] 断言 plan 定义不含 _edit 且 allowShell=false 时工具面正确。
    └── yaml-seed.test.ts                # [MODIFY] 断言 plan.yaml 技能/工具与 dev-triage 提示词新职责已导入 catalog。
```

## Key Code Structures

```ts
// types.ts —— 仅列契约
export type HandoffRelationKind = "handoff" | "reassign" | "continue" | "worker_completion";

export interface TriageCompletionNotice {
  traceId: string;
  workerTaskId: string;
  workerId: string;
  outcome: "completed" | "failed";
  summary: string;
  allWorkersDone: boolean;
  failedTaskIds: string[];
  remainingTaskIds: string[];
}
```

```ts
// worker/controls.ts —— 新回调签名
onWorkerCompletion?: (input: {
taskId: string;
outcome: "completed" | "failed";
definitionId: string;
}) => Promise