---
name: waiting-tasks-core-input
overview: 在核心层统一等待任务的提问与答题能力：确保任意团队下 AI 的 needs_input 都优先产出结构化单选/多选/自由输入题目，并在提交答案后自动恢复原任务执行。
todos:
  - id: core-question-normalizer
    content: 在 backend/src/tasks/questions.ts 实现核心题目规范化与文本兜底
    status: completed
  - id: core-question-contract
    content: 更新 commands、controls、loop、session 提示与 schema
    status: completed
    dependencies:
      - core-question-normalizer
  - id: answer-auto-resume
    content: 修改 app.ts 和 tasks.ts，提交答案后原子恢复任务
    status: completed
    dependencies:
      - core-question-normalizer
  - id: waiting-page-compat
    content: 调整等待页、api 类型和 i18n，兼容旧任务并提示恢复
    status: completed
    dependencies:
      - core-question-normalizer
      - answer-auto-resume
  - id: question-flow-tests
    content: 新增并更新后端测试覆盖题目规范化与答案续跑
    status: completed
    dependencies:
      - core-question-contract
      - answer-auto-resume
      - waiting-page-compat
  - id: verification
    content: 运行 typecheck、test、build 并修复回归问题
    status: completed
    dependencies:
      - question-flow-tests
---

## User Requirements

在等待输入任务页面提供统一的问题输入能力：AI 需要用户补充信息时，优先以结构化选项卡呈现，支持单选、多选和自由文本输入。该能力必须位于核心执行链路中，不依赖当前激活团队、团队技能或团队级提示词；无论切换哪个 active team，等待任务页面都能稳定使用。

## Product Overview

等待任务中的 AI 提问会变成可操作的题目区域。可推断候选答案时展示单选或多选按钮；无法安全推断时展示文本输入框。用户提交答案后，答案会写回任务目标，任务自动恢复执行，无需再次发送普通消息或手动确认 handoff。

## Core Features

- AI 的 `needs_input` 结果在核心层统一生成或规范化题目。
- 题目支持单选、多选、自由文本；缺选项的单选/多选自动降级为文本输入。
- 旧任务只有文字问题时，也能在页面以自由输入形式回答。
- 提交答案后自动恢复原任务，并把答案带入原 Worker 的下一轮执行。
- 能力对 Pi、Pizza 两种执行引擎以及所有 active team 一致生效。

## Tech Stack Selection

- 后端：现有 Node.js + TypeScript 架构，沿用 `WorkerControls`、`Ingress/Inbox`、`Storage/Prisma`、`node:test`。
- 前端：现有 React + TypeScript 页面与本地 i18n，沿用 `WaitingTasksPage.tsx` 和 `frontend/src/api.ts`。
- 复用现有 `_submit_result` 结果协议与 `TaskQuestion` / `TaskAnswer` 类型，不新增团队配置依赖。

## Implementation Approach

采用“核心结果规范化 + 核心续跑触发”的方案。

1. 在核心域层新增问题规范化工具，统一处理 AI 提交的 `questions` 和仅包含文字的 `notice`。对 `needs_input`，有候选项时生成单选或多选，没有可靠候选项时生成文本题；单选项不足、选项重复或非法类型时降级为文本题。
2. 在 `WorkerControls.submitResult` 这个双引擎共同入口调用规范化器，保证 Pi、Pizza 和所有团队执行结果落库前都经过同一套逻辑。核心提示词与 `_submit_result` 工具说明同步要求：需要用户输入时优先提供 `single/multi`，否则使用 `text`。
3. 答案提交不再只是保存文本，而是在同一数据库事务中保存答案和规范化题目、创建系统 trigger 与 inbox 项、将任务从 `waiting` 原子切换为 `active`。`WorkerLoop` 随后使用原任务、原 Worker、已更新的 objective 自动继续。
4. 权衡：候选答案推断采用确定性规则而非额外 LLM 调用，避免增加延迟和费用；规则保守，推断失败时落到文本输入，符合“尽量选项化”但不误导用户。复杂度为问题数和选项数的线性扫描，并加数量与长度上限；提交答案仅增加一次 trigger/inbox 写入。

## Implementation Notes

- 不修改团队定义或 skill 作为能力来源，避免 active team 切换导致能力差异；团队文件仅保留业务层提问策略。
- 规范化入口必须在 `WorkerControls.submitResult`，不要只在 `commands.ts`、前端或团队 prompt 中处理。
- 旧任务没有 `result.questions` 时，`submitTaskAnswers` 也要调用同一规范化器生成自由文本题，并持久化该题目，保证历史 waiting 任务可用。
- 答案恢复任务时不要走 handoff、Router 目标校验或 active team allowlist；直接给原 taskId 创建 system trigger 和 inbox 项。
- 使用条件更新 `where status = waiting` 保证重复提交/并发提交只恢复一次；trigger 使用唯一 externalId，inbox 使用现有 `insertOrGet` 去重。
- 复用现有 `answers.submitted` 事件语义，不输出答案正文或敏感信息到日志。
- 前端提交成功后任务会离开 waiting 列表，需要清理本地答案状态并提示“已提交并恢复执行”，避免停留在已恢复任务。
- 保持向后兼容：已有合法 `questions` 不变；`single/multi` 缺少 options 时降级为 text，而不是显示空选项区域。

## Architecture Design

```mermaid
flowchart LR
  A[AI needs_input via _submit_result] --> B[RESULT_SCHEMA]
  B --> C[WorkerControls submitResult]
  C --> D[normalizeTaskQuestions]
  D --> E[(Task.result.questions)]
  E --> F[WaitingTasksPage]
  F --> G[POST answers]
  G --> H[App submitTaskAnswers]
  H --> I[(Task active with answers)]
  H --> J[(system trigger and inbox)]
  J --> K[WorkerLoop resumes original task]
```

核心边界清晰：

- 题目生产边界：`WorkerControls.submitResult` 统一规范化并落库。
- 题目消费边界：`WaitingTasksPage` 只负责渲染核心层给出的结构化题目。
- 答案续跑边界：`App.submitTaskAnswers` + `Inbox` 直接恢复原任务，不依赖 handoff 或团队 allowlist。
- 团队层不再是该能力的前提条件，只保留“什么时候需要问业务问题”。

## Directory Structure

### Directory Structure Summary

本次改动集中在后端核心结果控制、答案提交续跑、前端等待页兼容和后端测试；团队配置不作为实现位置修改。

```
d:/my_git/opensuperagent/
├── backend/
│   ├── src/
│   │   ├── tasks/
│   │   │   └── questions.ts                 # [NEW] 核心问题规范化工具。接收 AI questions、notice、summary，生成安全的 TaskQuestion 数组；处理缺 id、重复 id、选项缺失、非法类型、文本兜底和保守候选推断。
│   │   ├── worker/
│   │   │   ├── commands.ts                   # [MODIFY] 放宽 questions item 对 id 的强制要求，由核心规范化器补 id；导出共享提问说明常量；更新 _submit_result description/help，明确 needs_input 优先 single/multi，否则 text。
│   │   │   ├── controls.ts                   # [MODIFY] 在 submitResult 落库前调用 normalizeTaskQuestions；needs_input 时始终持久化规范化后的 questions；其他 outcome 保持原行为。
│   │   │   └── loop.ts                       # [MODIFY] 在 buildWorkerPrompt 的 Pi/Pizza 工具说明和自动续跑提示中加入团队无关的结构化提问要求，强调选项优先与 text 兜底。
│   │   ├── session/
│   │   │   ├── pizza-agent.ts                # [MODIFY] 注册 _submit_result 时复用共享 question hint，保证 Pizza 工具描述包含结构化题目说明。
│   │   │   └── pi-agent.ts                   # [MODIFY] 同步 Pi 的 _submit_result tool description/promptSnippet，复用共享 question hint，避免双引擎行为不一致。
│   │   ├── app.ts                            # [MODIFY] submitTaskAnswers 使用核心规范化器校验旧任务；在同一事务中保存答案和题目、创建 system trigger、写入 inbox、触发任务恢复；返回结果增加 resumed 标识。
│   │   └── storage/
│   │       └── repos/
│   │           └── tasks.ts                  # [MODIFY] 新增或调整原子方法：在 status=waiting 条件下保存 objective、result.answers、result.questions，并将任务置为 active；防止重复提交恢复。
│   └── test/
│       ├── task-questions.test.ts            # [NEW] 单元测试 normalizeTaskQuestions：结构化题目保留、id 补全、非法选项降级、notice-only 文本兜底、保守选项推断、数量限制。
│       ├── worker-result.test.ts             # [MODIFY] 增加 WorkerControls 集成断言：needs_input 无 questions 时落库 text 题；Pi/Pizza 共用规范化结果。
│       ├── task-answers-api.test.ts          # [NEW] 覆盖 POST /api/tasks/:id/answers：保存答案、objective 包含答案、任务 active、inbox 有待处理项、重复提交失败、无需 handoff。
│       └── pi-runtime.test.ts                # [MODIFY] 断言 Pi 与 Pizza 共享的结果 schema 和 question hint 包含结构化题目说明。
├── frontend/
│   ├── src/
│   │   ├── api.ts                            # [MODIFY] answer 响应类型增加可选 resumed 字段；保持 TaskAnswer 契约不变。
│   │   ├── pages/
│   │   │   └── WaitingTasksPage.tsx          # [MODIFY] 使用派生 questions：已有结构化题目直接渲染，旧任务 notice-only 生成 text 题；提交成功后清理本地状态并提示自动恢复。
│   │   └── locales/
│   │       ├── zh.ts                         # [MODIFY] 更新答案提交文案，增加自动恢复提示。
│   │       └── en.ts                         # [MODIFY] 同步英文文案。
```

## Key Code Structures

```typescript
// backend/src/tasks/questions.ts
export function normalizeTaskQuestions(input: {
  questions?: unknown;
  notice?: string;
  summary?: string;
}): TaskQuestion[];
```

```typescript
// backend/src/storage/repos/tasks.ts
saveAnswersAndResume(
  id: string,
  answers: TaskAnswer[],
  objective: string,
  questions: TaskQuestion[],
): Promise<Task | null>;
```