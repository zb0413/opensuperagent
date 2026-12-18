---
name: task-completion-triage-root-cause
overview: 定位 task_b3a9f05db42b4a4a 完成后未转回 triage 的具体断点，基于代码链路与运行时证据给出根因结论，并准备针对性修复与回归测试。
todos:
  - id: collect-runtime-evidence
    content: 用 [subagent:code-explorer] 定位 data_root/state.sqlite，导出该任务的 status/result/toolActions/triggers/events 证据
    status: completed
  - id: trace-completion-chain
    content: 用 [mcp:codegraph] 追踪 submitResult 到 autoDispatch 全链路并核对证据落点
    status: completed
    dependencies:
      - collect-runtime-evidence
  - id: pinpoint-breakpoint
    content: 锁定具体断点：handoff 屏蔽、waiting 挂起、团队查找失败、幂等吞没或分派失败
    status: completed
    dependencies:
      - trace-completion-chain
  - id: root-cause-report
    content: 输出根因结论：含证据、代码行号与未转回 triage 的完整因果链
    status: completed
    dependencies:
      - pinpoint-breakpoint
  - id: fix-and-tests
    content: 提出最小修复建议与 triage-completion/handoff-service 回归用例，待确认后实施
    status: completed
    dependencies:
      - root-cause-report
---

## 用户需求
按上一轮诊断得出的推荐方案实施修复，重点增加幂等保护，防止 worker 任务完成后流程中断、不回 triage 的问题。当前处于 Plan Mode，确认前不修改任何文件。

## 产品概述
修复「worker 提交结果 → 通知团队 triage」链路的中断点：当 worker 自带 handoff 但该 handoff 校验失败时，仍要生成 worker_completion 通知并回到 triage；同时对完成通知的 handoff 幂等键做隔离，避免被早先的普通 handoff 吞掉，保证流程可持续推进。

## 核心功能
- handoff 失败时自动回退到 triage 完成通知，流程不中断
- worker_completion 与普通 handoff 使用相互隔离的幂等键，互不吞没
- 完成通知跳过 legacy 幂等键的抑制，避免通知静默丢失
- 非法 targetDefinition 返回明确错误，submit_result 结果附 warning 反馈给 worker
- 增加回归测试覆盖失败回退与幂等隔离


## 技术栈选择
- 后端：TypeScript + Node.js，测试框架 node:test
- 状态持久化：SQLite（Prisma），幂等基于 tool_actions 的 `(session_id, tool_call_id)` 主键与 triggers 的 `(source, external_id)` 唯一约束
- 测试基座：现有 `backend/test/helpers/harness.ts` 的 `temporaryApp` 与 fixture 团队

## 实施思路
针对两个独立根因分别修复，避免互相影响：

1. **完成通知被屏蔽**：`backend/src/worker/controls.ts` 的 `submitResult` 中，`onWorkerCompletion` 的触发条件含 `!input.handoff`，导致带 handoff 的提交一律不通知 triage。引入 handoff 失败标记，在 `onHandoff` 捕获异常时置位，使条件变为「无 handoff 或 handoff 失败」。成功时仍跳过，避免与 worker 已派发的下游任务重复。
2. **幂等键冲突**：`backend/src/handoff/index.ts` 中 toolActions 幂等键 `handoff:source:target` 与 ingress `externalId` 均不含 relationKind，早先任意 handoff 会吞掉完成通知。对 `relationKind === "worker_completion"` 追加 kind 维度，其他类型保持旧键以兼容历史数据；同时对完成通知跳过 legacy 键 `handoff:source` 的快捷返回。

### 关键决策与权衡
- **返回 warning 而非 ok:false**：改为 `ok:false` 会诱导 worker 重提交并可能重复派发任务；在 `{ok:true}` 上增加可选 `warning` 字段既能把失败原因回传 worker，又保持既有调用方兼容。warning 只进入返回值、不持久化到 toolAction，以免改变幂等标记语义。
- **仅隔离完成通知的键**：不为所有 relationKind 改键，降低历史数据兼容风险；普通 handoff 的既有幂等行为完全不变。
- **保留 triage 自环防护**：`completion.ts` 中 triage 任务不通知自身的判断不改，避免通知死循环。

## 实施注意事项
- 日志与反馈：沿用 `events.emit` 的 error 事件；warning 文案只含 targetDefinition 与简短原因，不输出大 payload 或敏感信息。
- 性能：仅字符串键拼接变化，无新增循环或数据库写入；完成通知分支跳过 legacy 查询，反而少一次查询。
- 影响半径：仅改 controls.ts、handoff/index.ts 及两个测试文件；app.ts 的回调装配、router/loop.ts 的 autoDispatch、completion.ts 的通知逻辑均不改动。
- 已知边界（不纳入本次范围）：若 handoff 被接受但 Router 的 `startTask` 校验失败导致 trigger 滞留 inbox，属另一类失败模式，另行跟进。

## 架构设计
修复后的关键路径如下，重点是 handoff 失败时的回退分支：

```mermaid
flowchart TD
  A[worker submitResult] --> B{带 handoff 且可派发}
  B -->|是| C[onHandoff requestHandoff]
  C -->|成功| D[跳过完成通知]
  C -->|失败| E[置 handoffFailure 并 emit error]
  B -->|否| F[直接置 handoffFailure 为空]
  E --> G{status 非 waiting}
  F --> G
  D --> G
  G -->|无 handoff 或 handoff 失败| H[onWorkerCompletion]
  H --> I[notifyWorkerCompletion 生成 worker_completion handoff]
  I --> J[隔离幂等键并创建 handoff trigger]
  J --> K[dispatchAutomaticHandoffs 创建 triage Task]
```

## 目录结构
```
d:/my_git/opensuperagent/backend/
├── src/
│   ├── worker/
│   │   └── controls.ts        # [MODIFY] submitResult 记录 handoff 失败标记；失败时仍调用 onWorkerCompletion；返回值增加可选 warning；保持 toolAction 记录时机不变。
│   └── handoff/
│       └── index.ts           # [MODIFY] requestHandoff 对 worker_completion 使用隔离的 toolActions 幂等键与 ingress externalId；完成通知跳过 legacy 键；非法 targetDefinition 错误提示列出可用 worker。
└── test/
    ├── triage-completion.test.ts  # [MODIFY] 新增 worker 提交非法 handoff 仍产生 worker_completion 通知、routerLoop.tick 后创建 triage Task 的用例。
    └── handoff-service.test.ts    # [MODIFY] 新增同 source 先普通 handoff 再 worker_completion 到同一 target 时两条 trigger 均创建、legacy 键不吞完成通知的用例。
```

## 关键代码结构
完成通知回退的触发条件（接口级意图，实现时据此调整 controls.ts）：
- 计算 `handoffFailure: string | null`，默认 null，onHandoff 捕获异常时赋值为错误摘要。
- 完成通知条件：`onWorkerCompletion 存在 且 status 非 waiting 且（无 input.handoff 或 handoffFailure 非空）`。
- 返回值：成功分支增加可选 `warning?: string`，仅当 handoffFailure 非空时填充。

