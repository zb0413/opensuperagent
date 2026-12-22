---
name: triage-core-prompt-status-and-failure-policy
overview: 在 TRIAGE_CORE_PROMPT 中补齐“收到 Worker 完成通知后更新/核对任务状态、下发前检查状态、按关键路径区分失败后是否继续派发并转人工”的规则，并核对与团队 triage YAML 及现有 outcome/状态语义的一致性。
todos:
  - id: verify-symbols
    content: 使用 [mcp:codegraph] 核对 triage 提示词注入与失败状态相关符号
    status: completed
  - id: update-core-prompt
    content: 在 TRIAGE_CORE_PROMPT 增加状态更新、派发前检查与失败分流规则
    status: completed
    dependencies:
      - verify-symbols
  - id: add-prompt-tests
    content: 在 triage-completion.test.ts 增加提示词关键规则断言
    status: completed
    dependencies:
      - update-core-prompt
  - id: run-verification
    content: 运行相关测试与 typecheck 验证改动无回归
    status: completed
    dependencies:
      - add-prompt-tests
---

## 用户输入

"triage的核心提示词增加收到Worker 完成通知后更新任务状态，下发任务前检查任务状态，非关键路径的任务执行失败转人工继续分发后续任务，必须完成拆能继续的任务失败后转人工，不继续分发任务"

`必须完成拆能继续`按错别字处理，理解为`必须完成才能继续`（关键路径）。

追加需求："@backend/teams/developer/definitions/plan.yaml 修改提示词，任务应列出依赖关系" —— plan worker 拆解任务时，每项任务必须显式列出依赖的任务 ID（无依赖写"无"），为 triage 判断关键路径与派发顺序提供输入。

## 产品概述

对共享 triage 核心提示词补充任务状态与失败分流规则，并强化 plan worker 的任务拆解提示词，使任务清单显式列出依赖关系，让 triage 的状态更新、派发前检查与关键路径失败分流有一致、可预期的输入。

## 核心功能

- 收到 `worker_completion` 通知后，基于快照更新并复核任务状态（已完成/失败/待派发）。
- 每次下发任务前先检查任务状态，避免重复派发已完成、已失败或仍在运行的工作。
- 非关键路径任务失败：转人工，但继续派发后续任务，不中断整条任务链。
- 必须完成才能继续的关键路径任务失败：转人工，并停止后续派发。
- plan worker 在 `docs/development-tasks.md` 中为每个任务项显式写明依赖（任务 ID 列表，无依赖写"无"），并在 `_submit_result` 的 summary 中按依赖顺序汇报。
- 失败分流与转人工语义需兼容现有 `_submit_result`、`handoff`、`needs_input` 等机制。

## 技术栈

- 现有后端：Node.js + TypeScript（ESM），测试使用 `tsx --test`。
- 配置与团队定义：YAML 定义 Worker/Team，`TRIAGE_CORE_PROMPT` 由 Router 在 `start_task` 时统一注入到 team triage 的 `systemPrompt`。
- 无需新增框架、运行时依赖或状态机。

## 实现方案与关键决策

- **以最小改动修改共享核心提示词**：主改动集中在 `backend/src/triage/prompts.ts`，因为该常量是全部 triage 共用、且由 `backend/src/router/tools.ts:112-125` 自动注入，修改一次即可作用于 requirements/developer/devops 所有团队。
- **纯提示词语义落地，不新增工具**：已核实 triage 仅有 `_read`、`_skill`、`_submit_result`，没有读取/修改其它 Task 状态的工具。因此"更新/检查任务状态"只能在提示词中定义为：以 `worker_completion` 的 `completionNotice` 快照、`checklistPendingIds`、`failedTaskIds`、`remainingTaskIds`、`openTaskIds`、`development-tasks.md` 清单为准更新 triage 自身的跟踪判断；持久化的 Task 状态仍由 `TriageCompletionService` 与 `WorkerControls` 管理，不在本次改动。
- **失败分流明确定义关键/非关键路径**：提示词要求 triage 在派发前后维护"关键路径（必须完成才能继续）"与"非关键路径（可并行/可跳过）"判断，依据 `development-tasks.md` 中任务项声明的依赖关系判定。非关键失败：记录失败、转人工、继续用 `outcome="completed"` + `handoff(autoDispatch=true)` 派发下一项；关键路径失败：只提交转人工结果，不提交任何 handoff，停止后续派发，由人工决定恢复或终止。
- **转人工采用兼容现有机制的表达**：用 `outcome="needs_input"` 表示需人工参与（系统落 `waiting`/Waiting for input）。但 `needs_input` 与立即派发后续任务存在天然冲突（当前 `WorkerControls` 只在 outcome=completed 或 failed+autoDispatch 时立即派发 handoff），所以提示词需要显式约束：非关键路径失败时不要在同一个 `needs_input` 结果里携带要立即执行的 handoff；应保证不阻断后续派发的前提下以 notice/questions 告知人工，或由人工确认后再由系统路由。避免过度承诺"needs_input 同时立即派发"，防止与现有代码语义冲突。
- **plan.yaml 提示词强化依赖输出**：在 `backend/teams/developer/definitions/plan.yaml` 的 `systemPrompt` 中，把现有"每项含依赖"的要求明确为：每个任务项必须写明"依赖：T-xx, ...（无依赖写"无"）"，依赖只能引用清单内任务 ID；`_submit_result` 的 summary 按依赖顺序列出任务与依赖。该信息与 triage 的关键路径判断形成闭环。不修改 SKILL.md 与解析器：`parseDevelopmentTasks` 只识别标题/复选框中的任务 ID，新增依赖行不影响解析。
- **与团队 YAML 的潜在冲突做最小化处理**：dev/requirements/devops triage YAML 均写有"提交时固定 outcome=completed"。核心提示词注入顺序在其后，优先级更高；本次只在核心提示词里声明"失败转人工属例外场景，优先于团队固定 outcome 语句"，避免大范围改动多个 YAML。
- **性能与可靠性**：仅字符串常量与 YAML 文本修改，无运行时遍历/数据库查询开销；避免引入除测试断言外的代码路径，降低回归风险。

## 实现说明

- 修改 `TRIAGE_CORE_PROMPT` 时保持现有 `[worker_completion]`、`completionNotice` 字段命名，不新增快照字段，避免联动修改 `TriageCompletionService` objective 文本与测试。
- 明确 `failedTaskIds` 处理从"可改派或向用户汇报"升级为"按关键/非关键路径分流"：非关键路径允许 `reassign` 或继续派发；关键路径不得自动 reassign、不得继续派发，必须转人工。
- "下发任务前检查状态"应绑定到已有数据：objective/notice 中引用 `checklistPendingIds`、`remainingTaskIds`、`openTaskIds`、`failedTaskIds`，避免重复派发同一 checklist 项或已终结任务。
- plan.yaml 只改提示词文本，不改 tools / skills 列表；依赖信息仍由 `_write` 写入 `docs/development-tasks.md`，与现有技能 `development-task-breakdown` 的要求一致。
- 测试中只断言提示词文本包含关键规则，不改动运行时行为断言，降低 blast radius。

## 架构设计

本次为共享提示词文本增强，不涉及系统架构或数据流改动；沿用 Router 注入、Triage 派发、WorkerControls 收尾的既有链路即可，不新增 Mermaid 图。

## 目录结构

- `backend/src/triage/prompts.ts` # [MODIFY] 重写 `TRIAGE_CORE_PROMPT` 的"Worker 完成通知与继续派发"部分：新增收到 completion 后更新/复核任务状态、派发前检查状态、非关键/关键路径失败分流转人工与是否继续派发的明确规则；保持现有注入方式与字段命名不变。
- `backend/teams/developer/definitions/plan.yaml` # [MODIFY] 在 `systemPrompt` 中明确要求 `docs/development-tasks.md` 每项任务列出依赖任务 ID（无依赖写"无"），并在 summary 中按依赖顺序汇报。
- `backend/test/triage-completion.test.ts` # [MODIFY] 在现有测试文件中新增针对 `TRIAGE_CORE_PROMPT` 文本的轻量断言，覆盖"更新任务状态""派发前检查状态""非关键路径继续派发""关键路径停止派发"四类关键词/语义。

## Agent Extensions

- **codegraph**
- Purpose: 修改前核对 `TRIAGE_CORE_PROMPT`、`start_task` 注入路径、`worker_completion` 通知生成、`_submit_result`/handoff/needs_input 状态语义等关键符号与调用关系。
- Expected outcome: 确认提示词改动不会与现有状态机或注入顺序冲突，且不遗漏受影响文件。