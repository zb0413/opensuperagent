---
name: dev-triage-duplicate-dispatch-and-sse-auto-redispatch
overview: 修复 dev-triage 清单完结登记误判导致的重复派发（T-03/T-09 等），并为 malformed SSE JSON 类瞬时模型传输错误增加有限的自动重派能力。
todos:
  - id: fix-checklist-owner
    content: 修复 development-tasks.ts 清单归属误判导致的重复派发
    status: completed
  - id: add-checklist-regression
    content: 在 triage-completion.test.ts 补充 T-03/T-09 回归用例
    status: completed
    dependencies:
      - fix-checklist-owner
  - id: classify-sse-failure
    content: 在 worker/loop.ts 与 completion.ts 识别 malformed SSE 瞬时失败
    status: completed
  - id: implement-auto-redispatch
    content: 在 completion.ts 实现有限次自动重派与转人工兜底
    status: completed
    dependencies:
      - classify-sse-failure
  - id: wire-retry-config
    content: 在 config.ts、config.yaml、app.ts 接入自动重派开关与上限
    status: completed
    dependencies:
      - implement-auto-redispatch
  - id: add-auto-retry-tests
    content: 新增 triage-auto-retry.test.ts 覆盖重派与熔断边界
    status: completed
    dependencies:
      - implement-auto-redispatch
      - wire-retry-config
  - id: verify-all-tests
    content: 运行相关测试并复核今日 trace 回放结果
    status: completed
    dependencies:
      - add-checklist-regression
      - add-auto-retry-tests
---

## 用户要求

- 分析今日 dev-triage 任务派发中 T-03、T-09 被多次分配的原因。
- 判断 T-10 的失败原因 `Error reading response: malformed server-sent event JSON.` 是否可以自动重派，并给出可落地的改造方案。

## 分析结论（基于今日 trace `task_684394dedfaa4b68` 运行时数据核验）

- **T-03/T-09 重复派发是系统清单登记缺陷，不是 triage 误判**：`analyzeTraceCompletion` 将 `result.artifacts` 含 `docs/development-tasks.md` 的所有任务一律视为「清单生成者」并从已派发统计中排除；而 worker 按提示词勾选清单并上报该文件，导致已完成任务的 `handoff.taskItemIds` 不生效，条目持续留在 `checklistPendingIds`，triage 依规反复派发。T-03 共派 4 次（另有 1 个同 trigger 并发产生的 `pending` 重复任务），T-09 共派 2 次；T-02/T-05/T-08/T-12~T-14 同类受影响。按系统逻辑回放今日 23 次 `worker_completion`，`checklistPendingIds` 与实际记录完全吻合。
- **T-10 可自动重派，但当前策略不会自动重派**：模型层 `llm-sse-guard` 已做 3 次 SSE 帧重试，耗尽后 run/task 失败；任务层按核心提示词规则 8 对关键路径失败转人工，必须由人工在等待页确认「重做 T-10」后才经 handoff `autoDispatch=true` 创建新任务并成功。该错误属瞬时传输故障，适合有限次自动重派，同时需保留关键路径失败转人工兜底。

## 核心功能

- 修正清单完结登记口径，消除同一任务项重复派发。
- 为 `malformed server-sent event JSON` 等瞬时传输失败提供有限次自动重派，超限或非瞬时失败仍转人工。

## 技术栈选型

沿用现有后端技术栈：Node.js + TypeScript（ESM）、SQLite/Prisma `Store`、`EventBus`、`HandoffService`、`RouterLoop`、`llm-sse-guard`、`config.yaml`，测试使用 `node:test`（`backend/test/*.test.ts`）。不引入新依赖。

## 实现思路

两项修复相互独立、低耦合：

1. **清单归属精准化（消除重复派发）**：在 `backend/src/triage/development-tasks.ts` 中，将 `checklistOwners` 从「所有上报 `development-tasks.md` 的任务」收窄为「实际提供清单内容的那一个任务（creator）」，其余终态 worker 任务一律按 `handoff.taskItemIds` 计入 `dispatched`。仅收窄排除范围，保留「文档 `- [x]` 勾选不能绕过完成门禁」的核心约束（现有测试 `backend/test/triage-completion.test.ts` 已覆盖）。

2. **瞬时传输错误的有限自动重派**：在 `TriageCompletionService.notifyWorkerCompletion` 中，先于转人工判定做确定性分类——依据 `EventBus` 中 `malformed_sse_exhausted` 告警与 `task.result.summary` 中的 `malformed server-sent event JSON` 识别瞬时传输失败；若满足重试条件（启用开关、同一任务项曾自动重试次数未达上限、无业务失败），直接通过 `handoff.requestHandoff` 以 `relationKind="reassign"`、`autoDispatch=true`、原 `taskItemIds` 与 `artifactPath` 自动派发新任务并短路本次 triage 通知；重试耗尽或非瞬时失败时走原有 `worker_completion` 通知，由 dev-triage 按规则 8 转人工。放在代码层而非提示词层，保证幂等与可测试性，并避免 LLM 误判。

## 性能与可靠性

- `analyzeTraceCompletion` 仍为单次遍历 + `payloadCache` 缓存 blob 读取，复杂度 O(N)，无额外 I/O 放大。
- 自动重派最多增加配置上限（默认 1 次）个任务，无轮询或后台常驻；借助 `handoff.requestHandoff` 的 `handoff:${source.id}:${targetId}` 幂等键和 trace 内重试次数统计防止重复派发与死循环。
- 分类信号来自结构化 SSE guard 告警，不解析原始 SSE 内容，避免日志泄露与误匹配；告警仍沿用现有脱敏日志规则。

## 实施要点

- 今日所有任务共享同一 workspace（`C:\Users\Aa\.opensuperagent\workspaces\task_684394dedfaa4b68`），清单文件会被 worker 修改并出现在 `artifacts`，这是根因前提；修复后不要放宽「只有结构化 `taskItemIds` 才能登记完结」的门禁。
- `HandoffService` 中 `canReassign` 要求 `source.status === "failed"`，自动重派需设置 `sourceOutcome: "failed"`、`autoDispatch: true`，并沿用 `initiatedBy: "worker"`。
- 05:04 产生的 `pending` 任务 `task_5d520e57e6514eda` 与 `task_e006c53824f04eae` 共用 trigger `trg_a308dace701e47f0`，属并发预留产生的孤立任务；本次不扩大改动范围，仅在测试中确认不会被计入 `dispatched`。

## 架构设计

```mermaid
flowchart LR
  W[Worker Run] -->|SSE malformed_json 重试耗尽| F[failRun outcome=failed]
  F --> C[TriageCompletionService]
  C -->|瞬时传输错误且未超上限| H[HandoffService reassign autoDispatch]
  H --> R[RouterLoop dispatchAutomaticHandoffs]
  R --> W
  C -->|超限或非瞬时错误| N[worker_completion 通知 dev-triage]
  N --> T[规则8 关键路径失败转人工 needs_input]
  C --> A[analyzeTraceCompletion 修正清单归属]
  A --> N
```

## 目录结构

```
backend/
├── src/
│   ├── triage/
│   │   ├── development-tasks.ts   # [MODIFY] 将 checklistOwners 收窄为清单 creator 任务，确保上报清单文件的已完成 worker 仍按 handoff.taskItemIds 登记完结
│   │   └── completion.ts          # [MODIFY] 增加瞬时传输失败分类、有限次自动重派（reassign + autoDispatch）与重试计数，超限/非瞬时失败保留原转人工路径
│   ├── types.ts                   # [MODIFY] 为 TriageCompletionNotice 增加可选自动重派诊断字段（如 retryableFailure / autoRetryAttempt）
│   ├── worker/
│   │   └── loop.ts                # [MODIFY] 在 failRun 错误事件中附带结构化 failureKind，便于无歧义分类 malformed SSE 故障
│   ├── config.ts                  # [MODIFY] 解析 execution.autoRetry 配置（enabled、maxAttempts、backoffMs），提供默认安全值
│   └── app.ts                     # [MODIFY] 将 autoRetry 配置注入 TriageCompletionService 构造参数
├── config.yaml                    # [MODIFY] 新增 execution.autoRetry 配置段
└── test/
    ├── triage-completion.test.ts  # [MODIFY] 补充 T-03/T-09 回归：worker 上报清单文件仍正确从 checklistPendingIds 移除，且 [x] 勾选不能绕过门禁
    └── triage-auto-retry.test.ts  # [NEW] 覆盖 malformed SSE 自动重派、次数上限熔断、非瞬时错误不重派、开关关闭路径
```

## 关键代码结构

`TriageCompletionService` 新增可选配置参数 `autoRetry?: { enabled: boolean; maxAttempts: number }`；自动重派判定返回 `boolean`，为 `true` 时短路 `worker_completion` 通知。`readChecklist` 调整为同时返回用于解析的清单文本与 owning task id，供 `analyzeTraceCompletion` 仅排除该 creator 任务。