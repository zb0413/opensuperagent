---
name: triage 人工确认与任务派发门禁
overview: 修复 triage 收尾逻辑：代码强制所有 triage 最终状态进入 waiting 由人工确认完成，并让 plan 完成后的 allWorkersDone 计算识别开发任务清单未完成项，阻止只做计划就结束。
todos:
  - id: checklist-module
    content: 新增 development-tasks.ts 清单解析与完成判定，并接入 completion.ts 的 allWorkersDone 计算
    status: completed
  - id: triage-gate
    content: 扩展 types.ts 标记字段，在 controls.ts/app.ts 实现 triage 收尾门禁与强制 waiting
    status: completed
    dependencies:
      - checklist-module
  - id: frontend-confirm
    content: 前端 WaitingTasksPage 增加人工确认按钮并补充中英文案
    status: completed
    dependencies:
      - triage-gate
  - id: triage-prompts
    content: 更新三个团队 triage 提示词，移除提示驱动的完成判断表述
    status: completed
  - id: tests
    content: 更新 completion 测试并新增清单解析、收尾 waiting、确认流程测试
    status: completed
    dependencies:
      - checklist-module
      - triage-gate
      - frontend-confirm
---

## 产品概述

修复开发者团队的任务收尾链路：triage 任务不再由提示词自行判定"整体结束"后直接标记完成，而是统一进入"人工确认"状态，由人工显式确认后才真正完成。

## 核心需求

- triage 收尾的最终状态由**代码强制**为 waiting（复用现有状态），由人工通过现有确认接口 complete；该行为用代码实现，不写在提示词中。
- triage 的**任务派发与团队管理职能保留并写在 triage 核心 system prompt 里**（Worker 职能对照表、派发规则、按阶段选 worker、objective 自包含等），这部分仍由 triage LLM 负责，不移除、不下放。
- plan 任务完成后，dev-triage 必须继续将 `docs/development-tasks.md` 中的任务项逐项派发给执行 worker（backend/frontend/qa/docs），直到清单项全部派发且对应下游任务终态，才判定整体结束。
- 代码门禁识别清单未完成项，阻止 triage 在仅完成计划后提前收尾（修复 `task_a1595227886c4fdc` 只做计划就结束的问题）。
- 完成判定采用"清单项数与 trace 下游任务对照 + 所有下游任务终态"相结合。
- 三个团队（developer / requirements / devops）的 triage 收尾统一走人工确认。

## 已确认的方案选择

- 复用 waiting 状态 + 现有确认接口，改动最小。
- triage LLM 派发 + 代码门禁（修正 `allWorkersDone` 计算，纳入清单判定）。
- 完成判定：清单项数对照且下游任务全终态。
- 派发/团队管理职能保留在 triage 核心 system prompt；仅"整体是否结束的最终收尾状态"由代码强制。

## 边界与不影响范围

- 不影响无 plan 清单的普通 trace（直接 backend/frontend/qa/docs 任务）。
- 不影响 requirements / devops 团队的非计划类正常分诊流程。
- 人工确认接口保持幂等，可重复调用无副作用。

## 技术栈选型

- 后端：Node.js + TypeScript（现有工程），Prisma + SQLite/PostgreSQL，测试用 node:test。
- 前端：React + TypeScript（现有工程），复用已存在的 `api.confirmTask()`。
- 不引入新框架或新状态枚举，沿用现有 `TaskStatus` 的 `waiting` 与 `POST /api/tasks/:id/confirm`。

## 实现思路与关键决策

核心是把"整体是否完成"和"收尾进入人工确认"两件事从提示词搬到代码，同时保留 triage 的派发/团队管理职能在核心 system prompt：

1. **清单解析与完成判定（新增共用模块）**：从 trace 中 `plan` 任务的产物读取 `docs/development-tasks.md`，解析出任务项 ID 集合（兼容真实格式 `### T-01 ...` 与测试格式 `- [ ] item`）；从 trace 下游非 triage 任务的 objective 中提取已派发的任务项 ID；得到 `pendingIds = 清单项 - 已派发且终态项`。判定 `allWorkersDone = 下游无 remaining 且 清单存在 且 pendingIds 为空`。无清单的 trace 保持原逻辑（不受影响）。此模块由 `completion.ts` 与 `controls.ts` 共用，避免重复解析逻辑（DRY）。

2. **修正 completion 通知**：`TriageCompletionService.notifyWorkerCompletion` 用上述判定替换 `allWorkersDone: remaining.length === 0`，并在 `TriageCompletionNotice` 增加 `checklistTotal` / `checklistPendingIds` 字段；`buildObjective` 仅做事实陈述（清单待办数），不再用提示词"教" triage 判定完成与否。

3. **代码门禁 + 强制 waiting（核心修复）**：在 `WorkerControls.submitResult` 中，通过构造参数注入 triage 定义 ID 集合（由 `app.ts` 从 `config.teams` 收集）。当提交者是 triage 任务、outcome 为 `completed`、且不带 handoff（即"收尾"动作）时：

- 若清单仍有 `pendingIds` → 拒绝提交，返回 `ok:false` 并给出明确 reason（要求继续派发），从源头阻止提前收尾；
- 若清单已完成 → 强制 `status = "waiting"`，并在 `TaskResult` 写入 `awaitingConfirmation: true`，进入人工确认。
门禁拒绝不写 `taskResult`、不触发 `onTaskSettled`/`onWorkerCompletion`，保证无副作用。

4. **前端人工确认入口**：`WaitingTasksPage` 对带 `awaitingConfirmation` 标记且无 questions/handoff 的 waiting 任务，展示"确认完成"按钮，调用已有 `api.confirmTask()`；补充中英文案。`confirmTask()` 已实现 waiting→completed 并 finalize workspace，无需改动后端确认逻辑。

5. **提示词收敛（保留派发/团队管理职能）**：三个 triage yaml 的 systemPrompt 保留并强化"任务派发与团队管理"章节（Worker 职能对照表、按开发流程阶段选唯一 worker、objective 自包含、清单任务按依赖逐项派发、把派发写在 `_submit_result` 的 handoff 字段）。仅修改"Worker 完成通知与整体结束判断"段落：移除"由 triage 自行核对验收标准、用 outcome=completed 收尾 / 用 needs_input 交人工"的提示驱动表述，改为事实陈述——收到 completion 通知后依据快照中的清单待办数决定是否继续派发下一个 worker；整体完成的最终判定与转入人工确认由系统代码负责，triage 无需（也不应）自行判定"整体结束"。派发环节仍由 triage LLM 负责（objective 中要求带清单项 ID，供代码对照）。

## 实现要点（执行细节）

- 性能：清单解析仅在 worker 完成/收尾时触发，扫描单个产物文件，复杂度 O(清单项数)；解析结果通过 completionNotice 传递，避免每个 run 重复读取。
- 日志：门禁拒绝与收尾转 waiting 复用 `events.emit` / `getRedactor`；拒绝 reason 需可执行（说明还有多少待办项、需派发哪些），避免每轮刷屏（可复用 `emitTaskDiagnosticOnce` 的去重键思路）。
- 影响控制：`triageIds` 精确来自 `config.teams` 的 triage 字段，仅对 triage 任务生效；`awaitingConfirmation` 为可选字段，向后兼容；旧 `waiting + handoff` 的 deferred 确认流程不受影响。
- 依赖注入：`WorkerControls` 新增 triageIds（与可能的清单判定依赖）参数；全项目仅 `app.ts:253` 一处实例化，改动面可控。
- 幂等与健壮：清单产物缺失时按"无清单"降级为原逻辑，避免因文件缺失卡死；确认接口幂等性保持不变。

## 架构设计

```mermaid
flowchart TD
    A[worker 提交结果] --> B{是否 triage 任务?}
    B -- 否 --> C[正常完成并通知 triage]
    B -- 是 --> D{带 handoff?}
    D -- 是 --> E[正常分诊派发]
    D -- 否 --> F{代码判定清单仍有待办?}
    F -- 是 --> G[拒绝提交 要求继续派发]
    F -- 否 --> H[强制 waiting 并标记 awaitingConfirmation]
    H --> I[人工确认后转 completed]
```

## 目录结构

```
backend/
├── src/
│   ├── types.ts                          # [MODIFY] TriageCompletionNotice 增加 checklistTotal/checklistPendingIds；TaskResult 增加可选 awaitingConfirmation 标记。
│   ├── triage/
│   │   ├── development-tasks.ts          # [NEW] 清单解析与完成判定：parseDevelopmentTasks(content) 兼容 T-xx 标题与 checkbox；analyzeTraceCompletion(store, paths, traceId) 返回待办项、已派发项、allWorkersDone。
│   │   └── completion.ts                 # [MODIFY] 用清单判定替换 allWorkersDone 计算；completionNotice 携带清单统计；buildObjective 改为事实陈述。
│   ├── worker/
│   │   └── controls.ts                   # [MODIFY] 构造函数注入 triageIds 与判定依赖；submitResult 中对 triage 无 handoff 的 completed 增加门禁拒绝与强制 waiting + 打标。
│   └── app.ts                            # [MODIFY] 从 config.teams 收集 triageIds 并装配到 WorkerControls/清单判定模块。
├── teams/
│   ├── developer/definitions/dev-triage.yaml       # [MODIFY] 保留/强化核心 systemPrompt 中的任务派发与团队管理职能；仅收敛"整体结束判断"段落，改为系统判定与人工确认。
│   ├── requirements/definitions/requirements-triage.yaml  # [MODIFY] 同上，统一收尾走人工确认。
│   └── devops/definitions/devops-triage.yaml       # [MODIFY] 同上，统一收尾走人工确认。
└── test/
    ├── triage-completion.test.ts         # [MODIFY] 修正 plan 完成即 allWorkersDone=true 的断言；覆盖清单待办、完成通知字段。
    ├── development-tasks.test.ts         # [NEW] 单测清单解析（两种格式）与 analyzeTraceCompletion 判定。
    └── worker-result.test.ts             # [MODIFY] 覆盖 triage 收尾强制 waiting、门禁拒绝、人工 confirm 后 completed。
frontend/src/
├── pages/WaitingTasksPage.tsx            # [MODIFY] 对 awaitingConfirmation 的 waiting 任务展示"确认完成"按钮，调用 api.confirmTask()。
└── locales/
    ├── zh.ts                             # [MODIFY] 增加确认按钮与提示文案。
    └── en.ts                             # [MODIFY] 增加对应英文文案。
```

## 关键代码结构

```ts
interface DevelopmentTaskItem {
  id: string;        // "T-01" 或由 checkbox 序号生成
  title: string;
  done: boolean;
}

interface DevelopmentTaskAnalysis {
  hasChecklist: boolean;
  total: number;
  completed: number;
  pendingIds: string[];
}

// TriageCompletionNotice 新增：checklistTotal: number; checklistPendingIds: string[]
// TaskResult 新增可选字段：awaitingConfirmation?: boolean
```

## Agent Extensions

### MCP

- **codegraph**
- Purpose: 执行阶段精确定位 `submitResult`、`allWorkersDone`、`TriageCompletionNotice`、`TaskResult` 等符号的全部定义与引用，确保跨文件改动不遗漏调用点。
- Expected outcome: 得到受影响符号的完整引用清单与调用路径，支撑安全改动与回归验证。