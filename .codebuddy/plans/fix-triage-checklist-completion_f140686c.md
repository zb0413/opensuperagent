---
name: fix-triage-checklist-completion
overview: 修复 dev-triage 在任务清单未实际派发完成时误判整条链路结束的问题：匹配清单项前剥离 handoff 内联载荷，优先用结构化派发元数据判定完成，修复 checkbox 完成态被去重丢弃，并补回归测试。
todos:
  - id: handoff-metadata
    content: 扩展 types.ts、commands.ts、handoff/index.ts、app.ts，为 handoff 与完成通知传递 taskItemIds、结果状态与 changedFiles 元数据
    status: completed
  - id: fix-checklist-analysis
    content: 重构 development-tasks.ts：修复 checkbox done 合并、新增 stripHandoffPayload、优先用结构化元数据判定完成，并接入 controls/completion 的 paths
    status: completed
    dependencies:
      - handoff-metadata
  - id: completion-notice-trim
    content: 改造 completion.ts 与 controls.ts：完成通知只输出元数据并停止内联清单全文，收尾门禁复用结构化分析
    status: completed
    dependencies:
      - handoff-metadata
  - id: update-triage-prompts
    content: 更新 TRIAGE_CORE_PROMPT、dev-triage.yaml 与 _submit_result 帮助文案，要求 handoff 携带 taskItemIds 等元数据
    status: completed
    dependencies:
      - fix-checklist-analysis
  - id: regression-tests
    content: 新增并更新 development-tasks.test.ts 与 triage-completion.test.ts 回归用例，运行后端测试验证通过
    status: completed
    dependencies:
      - completion-notice-trim
      - update-triage-prompts
---

## 需求概述

针对 `task_4130164ea832411e` 中 dev-triage 误判整条链路完成的问题实施修复：任务清单 `docs/development-tasks.md` 有 T-01 至 T-17 共 17 项，但只派发了 T-01，却因 handoff 内联整份清单导致 `analyzeTraceCompletion` 文本匹配命中全部 ID，使完成通知误报 `checklistPendingIds=[]`、`allWorkersDone=true`，dev-triage 据此勾选全部 17 项并提交收尾、被系统判定结束。

## 核心功能要求

- 在 `analyzeTraceCompletion` 匹配任务项 ID 前剥离 `# Handoff payload` 段，只依据派发指令部分，避免将引用的清单原文当作完成证据。
- 引入结构化派发元数据（handoff 的当前任务项 ID、完成状态、修改文件清单等），优先据此判定清单项是否已派发/完结，保留剥离后的 objective/summary 文本匹配作为历史数据回退。
- 修复 `parseDevelopmentTasks` 中标题与复选框同 ID 去重时复选框 `[x]` 完成态被丢弃的问题。
- handoff 仅转递当前任务项 ID、完成状态、变更文件清单等元数据；完成通知不再携带整份清单正文，避免污染完成判定与提示词。
- 补充回归测试：模拟 `artifactPath` 内联整份清单、仅派发 T-01 后完成，断言 `checklistPendingIds` 仍为 T-02 至 T-17 且 `allWorkersDone=false`，收尾门禁继续拦截。

## 技术栈选择

- 语言/运行时：TypeScript + Node.js（沿用现有 `backend` 工程）。
- 测试：内置 `node:test` + `assert/strict`（沿用 `backend/test` 现有风格与 `temporaryApp` harness）。
- 持久化：无需数据库迁移；结构化元数据写入既有 trigger payload（blob）与 `TaskResult` JSON。
- 不新增第三方依赖，不做前端改动。

## 实现方案

### 关键决策

1. **文本匹配兜底 + 结构化元数据优先**：`analyzeTraceCompletion` 对每个非 triage、非清单持有者、已终态的 worker 任务，优先读取其 `handoffTriggerId` 对应 trigger payload 中的 `handoff.taskItemIds` 作为已派发项；缺失时回退到「剥离 `# Handoff payload` 后的 objective + result.summary」做 ID 匹配。兼顾历史 trace 兼容与彻底消除内联清单误判。
2. **剥离函数独立可测**：新增 `stripHandoffPayload(text)` 纯函数：定位行首 `# Handoff payload` 标题（大小写不敏感、正则 `^#\s+Handoff payload\b`）并截断其后所有内容（含内联文档与「用户确认的答案」段），仅保留派发指令前缀。
3. **结构化元数据链路**：在 `HandoffDirective` / `HandoffRequest` 增加 `taskItemIds?: string[]`、`changedFiles?: string[]`；`_submit_result` 的 `RESULT_SCHEMA.handoff`（`additionalProperties: false`）同步增加两字段及帮助文案；`app.ts` 的 `WorkerControls`→`onHandoff` 透传；`HandoffService.requestHandoff` 将两字段合并进 `effective` 并写入 trigger payload 的 `handoff` 对象（与 `sourceOutcome`、`completionNotice` 同层）；`changedFiles` 缺省时回退 `source.result.artifacts`。
4. **完成通知只转元数据**：`TriageCompletionNotice` 增加 `workerTaskItemIds: string[]` 与 `changedFiles: string[]`，由 `completion.ts` 从完成任务的 dispatch 元数据与结果 artifacts 填充并在 `buildObjective` 输出；`notifyWorkerCompletion` 请求 handoff 时显式 `artifactIndex: -1`，不再内联 `development-tasks.md` 全文（`checklistPendingIds` 行已包含任务项 ID，现有断言仍满足）。
5. **复选框完成态语义**：`parseDevelopmentTasks` 改为按 ID 合并标题与复选框：标题先行登记（`done:false`），后续同 ID 复选框把 `done` 合并为 `true`（标题缺省时取复选框文本为 title）。`analyzeTraceCompletion` 中「已完结」以 worker 任务的派发/文本证据为准，checkbox `done` 仅作清单展示状态，不再单独作为系统完成证据（与 `TRIAGE_CORE_PROMPT` 规则 15「更新清单只是维护文档」一致，防止 triage 自行勾选绕过门禁）。

### 性能与可靠性

- 每条 trace 任务数为十量级，按需读取 trigger payload（blob JSON）为 O(任务数) 小文件读取；在同一次分析内用 `Map<triggerId, payload>` 做局部缓存避免重复读取。
- 所有读取与解析失败保持降级：payload 读取失败/字段缺失 → 回退文本匹配；不抛出异常阻塞完成通知。
- 门禁（`WorkerControls.submitResult`）与完成通知（`TriageCompletionService`）复用同一 `analyzeTraceCompletion`，需向两处构造注入 `paths`（`app.ts` 已有 `this.paths`），`paths` 作为可选参数保持既有单测调用兼容。

## 实现注意事项

- `backend/src/worker/commands.ts` 的 `RESULT_SCHEMA.handoff` 为 `additionalProperties: false`，新增 `taskItemIds`（string 数组）与 `changedFiles`（string 数组）后，`pi-agent.ts` 与 CLI 两条 `_submit_result` 路径自动生效，无需分别改。
- `dev-triage.yaml` 规则 5 与 `TRIAGE_CORE_PROMPT` 需同步要求 handoff 携带 `taskItemIds`（如 `["T-01"]`），并声明「不得把清单全文粘贴进 objective」；`backend/test/triage-completion.test.ts` 中固定短语断言（如「更新任务状态」「派发前检查任务状态」「completionNotice」）不要删除。
- 无 `taskItemIds` 的历史任务与现有测试（objective 写 `Implement T-01 ...`）必须继续靠剥离后文本匹配通过。
- `handoff-service.test.ts` 现有用例断言 child.objective 含 objective 文本（`/build a thing/`），正常 handoff 的文档内联/复制策略保持不变，避免回归；仅完成通知侧停止内联 checklist。
- 不修改运行时数据目录 `C:/Users/Aa/.opensuperagent` 中的数据库与工作区。

## 架构设计

保持现有分层不变：`worker`（提交与门禁）与 `triage`（完成分析/通知）共享 `triage/development-tasks.ts` 纯分析与解析逻辑；`handoff` 负责把指令元数据写入 trigger payload；`router/tools.ts` 在 `startTask` 时已从同一 payload 读取 `handoff` 字段，无需新增表结构。数据流：

```mermaid
flowchart LR
    A["dev-triage _submit_result handoff (taskItemIds, changedFiles)"] --> B["WorkerControls.submitResult"]
    B --> C["HandoffService.requestHandoff\n写入 trigger payload.handoff"]
    C --> D["RouterTools.startTask\n创建 worker Task"]
    D --> E["worker 完成 result.artifacts"]
    E --> F["TriageCompletionService.notifyWorkerCompletion"]
    F --> G["analyzeTraceCompletion\n(结构化元数据优先 + 去 payload 文本回退)"]
    G --> H["TriageCompletionNotice\nchecklistPendingIds / allWorkersDone"]
    H --> I["WorkerControls submit 收尾门禁"]
```

## 目录结构（改动文件）

```
d:/my_git/opensuperagent/backend/
├── src/
│   ├── triage/
│   │   ├── development-tasks.ts   # [MODIFY] 新增 stripHandoffPayload；parseDevelopmentTasks 合并 heading/checkbox done 态；analyzeTraceCompletion 增加可选 paths 参数，优先读 task.handoffTriggerId 的 trigger payload.handoff.taskItemIds，缺失时回退剥离 payload 后的 objective/summary 匹配；checkbox done 不再单独作为完成证据；增加 payload 读取缓存与异常降级
│   │   ├── completion.ts          # [MODIFY] 构造注入/使用 paths；从完成任务读取派发元数据填充 TriageCompletionNotice.workerTaskItemIds/changedFiles；buildObjective 输出元数据行；worker_completion handoff 传 artifactIndex: -1 不再内联清单全文
│   │   └── prompts.ts             # [MODIFY] TRIAGE_CORE_PROMPT：完成通知说明结构化元数据；派发规则要求 handoff 携带 taskItemIds，禁止把清单全文当完成证据或粘贴进 objective
│   ├── types.ts                    # [MODIFY] HandoffDirective/HandoffRequest 增加 taskItemIds、changedFiles；TriageCompletionNotice 增加 workerTaskItemIds、changedFiles
│   ├── worker/
│   │   ├── commands.ts             # [MODIFY] RESULT_SCHEMA.handoff 增加 taskItemIds/changedFiles 字段；help 文案说明引用式 handoff 必须带 taskItemIds、只传元数据
│   │   └── controls.ts             # [MODIFY] 构造增加可选 paths 并透传给 analyzeTraceCompletion；透传 directive.taskItemIds/changedFiles 到 onHandoff
│   ├── handoff/index.ts            # [MODIFY] effective 合并 taskItemIds/changedFiles；trigger payload.handoff 写入两字段（changedFiles 缺省回退 source.result.artifacts）
│   └── app.ts                      # [MODIFY] WorkerControls onHandoff 透传 taskItemIds/changedFiles；向 WorkerControls 与 TriageCompletionService 注入 this.paths
├── teams/developer/definitions/
│   └── dev-triage.yaml             # [MODIFY] 规则 5 要求 handoff 附 taskItemIds（当前任务项 ID）与可选 changedFiles，不要内联清单原文
└── test/
    ├── development-tasks.test.ts   # [MODIFY] 更新混合 heading/checkbox 用例并新增 [x] 合并 done 用例；新增 stripHandoffPayload 用例
    └── triage-completion.test.ts   # [MODIFY] 新增回归：artifactPath 内联整份 T-01~T-17 清单、仅派发 T-01(taskItemIds) 后完成，通知 checklistPendingIds=T-02~T-17、allWorkersDone=false，收尾门禁拒绝并要求继续派发；另加无 taskItemIds 的剥离回退用例与 triage 勾选全部 [x] 不绕过用例
```