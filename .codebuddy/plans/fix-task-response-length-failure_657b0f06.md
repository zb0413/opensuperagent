---
name: fix-task-response-length-failure
overview: 为任务 task_b7a10b7771314b45 的输出长度截断失败制定修复计划：恢复当前需求定稿链路，并修正系统对 length stop 的处理与诊断，补充可验证回归。
todos:
  - id: verify-chain
    content: 用 [mcp:codegraph] 和 [subagent:code-explorer] 复核停止链路与影响
    status: completed
  - id: fix-diagnostics
    content: 修正响应长度事件文案与 payload，覆盖 pi/pizza
    status: completed
    dependencies:
      - verify-chain
  - id: tighten-prompt
    content: 收紧 requirements-grill 定稿提示与分段写入约束
    status: completed
    dependencies:
      - verify-chain
  - id: update-docs
    content: 更新 README 和示例配置中的长度停止说明
    status: completed
    dependencies:
      - fix-diagnostics
      - tighten-prompt
  - id: add-regression
    content: 补充长度截断诊断与正常流转回归测试
    status: completed
    dependencies:
      - fix-diagnostics
      - tighten-prompt
  - id: verify-and-recover
    content: 运行检查测试，窄范围续跑失败任务并核验交接
    status: completed
    dependencies:
      - update-docs
      - add-regression
---

## 用户要求

针对 `task_b7a10b7771314b45` 的失败原因制定可执行修复计划：该任务在收到 6 个需求澄清答复后，第二轮模型响应因输出长度限制被截断，最终失败；需要既能恢复当前任务，又能降低同类失败再次发生的概率。

## 产品概述

修复后，当前爬虫管理系统需求任务应基于已收集答复完成需求文档定稿，并正常进入 `requirements-review` 交接链路；系统日志和任务事件应准确说明失败或恢复原因。

## 核心功能

- 恢复当前失败任务：使用窄范围续跑，避免在单条回复中输出完整长文档。
- 防止复发：约束 `requirements-grill` 收到答复后按章节增量写文件，并压缩提交摘要。
- 修正诊断：将 `length` 停止事件明确解释为“模型响应长度超限”，而不是“上下文窗口耗尽”。
- 保持状态机兼容：默认仍将不可恢复的长度截断判为失败，支持显式续跑。
- 补充回归测试：覆盖长度截断诊断、错误策略行为，以及正常任务流转不受影响。

## Tech Stack Selection

沿用现有工程栈，不引入新依赖：

- 后端：Node.js 22、TypeScript、Prisma、SQLite。
- 测试：Node 内置 test runner。
- 配置与团队定义：YAML 团队定义、运行时 JSON 设置、Console HTTP API。
- 事件可观测性：现有 `EventBus` journal、任务详情 API、SSE 广播。
- 当前任务恢复：复用 `POST /api/tasks/{id}/continue`，不新增 API。

## Implementation Approach

采用“恢复当前任务 + 修复根因 + 补充验证”的双轨方案。

1. 当前任务恢复：发送窄范围续跑提示，要求 Worker 直接读取现有 `docs/requirements.md` 与 `CONTEXT.md`，只吸收已收集的 6 个答复，分章节增量修改文件，不在助手消息中复述全文，最后以 `completed` 提交并 handoff 给 `requirements-review`。
2. 防止复发：修改 `requirements-grill` 定义提示词，明确收到答复后的定稿流程、短摘要约束、分段写入约束和 handoff 约束；必要时通过既有团队包导入流程或重启使定义生效。
3. 修正诊断：`ContextRun.handleOverflow()` 当前把任何 `stopReason=length` 都描述成上下文窗口耗尽，但日志中的输入上下文占用仅约 1.4%，真实原因是模型输出 `maxTokens=8192` 被截断。事件应改为“响应长度超限”，并在 payload 中提供 `reason=response_length`、`stopReason`、`maxTokens`、输入占比和策略。
4. 保持默认策略 `onOverflow=error` 不变：全局改为 `resume` 或 `retry_trimmed` 可能掩盖没有产物的 Run，影响状态机语义；提高 `maxTokens` 也依赖 provider 实际能力，当前 provider 报告为 8192，因此首轮不采用。
5. 性能影响：事件字段补充与提示词调整均为 O(1)；分段写入会增加少量工具调用，但避免单次超长输出，降低任务失败和人工重试成本。

## Implementation Notes

- 不修改 `TaskStatus`、状态机语义、数据库 schema 或前端 UI。
- 复用现有 `EventBus` 的 `context_overflow`、`error`、`run_failed` 事件类型，不新增事件 kind，避免前端适配成本。
- `pi-agent.ts` 与 `pizza-agent.ts` 都调用同一个 `ContextRun.handleOverflow()`，因此系统性诊断修正集中在 `backend/src/context/runtime.ts`，并分别用测试确认两类 agent 行为一致。
- 事件日志不得输出密钥、大 payload 或完整文档内容；只记录固定摘要、runId、限制值和占比。
- `requirements-grill` YAML 属于团队定义源，运行中的定义来自数据库导入结果；修改后必须重新导入或重启服务，并通过 `GET /api/definitions` 确认生效。
- 当前任务产物位于用户数据目录，恢复时只修改该任务 workspace 内的需求文档，不覆盖其他项目文档。
- 保留失败后显式重试语义；测试 `backend/test/worker-result.test.ts` 已验证同 workspace 重试路径，应继续通过。

## Architecture Design

本次修改不引入新架构模式，沿用现有链路：

- `Console API` 接收续跑请求。
- `App.submitConsole()` 将续跑路由到原任务。
- `WorkerLoop` 调度 `requirements-grill` Run。
- `PiFacade` 调用模型并处理 `stopReason`。
- `ContextRun.handleOverflow()` 记录长度停止诊断。
- `EventBus` 持久化事件并广播到任务详情与 SSE。
- Worker 通过 `_read`、`_edit`、`_write`、`_skill`、`_submit_result` 完成定稿与交接。

## Directory Structure

```text
d:/my_git/opensuperagent/
├── backend/src/context/runtime.ts
│   # [MODIFY] 修正 handleOverflow 的事件摘要与 payload。将 length 停止明确标记为响应长度超限，
│   # 保留策略返回值语义；输出 inputRatio、stopReason、maxTokens、strategy、compacted 等可观测字段。
├── backend/teams/requirements/definitions/requirements-grill.yaml
│   # [MODIFY] 补充收到用户答复后的定稿流程：先读取现有产物，按章节增量编辑，
│   # 禁止在助手消息中复述完整文档，提交摘要与 handoff objective 保持简短。
├── backend/test/response-length-diagnostics.test.ts
│   # [NEW] 新增 ContextRun.handleOverflow 单元回归测试：覆盖 error 策略返回 false、
│   # resume 策略返回 true、事件 kind 保持 context_overflow、摘要不再出现“Context window exhausted”。
├── README.md
│   # [MODIFY] 更新上下文治理说明，明确 onOverflow 处理的是模型响应 length 停止，
│   # payload ratio 表示输入上下文占用，不等同于输出长度超限。
├── backend/config.yaml
│   # [MODIFY] 更新 context_limits.onOverflow 行内注释，说明该开关针对响应长度停止。
├── backend/config.example.yaml
│   # [MODIFY] 同步示例配置注释，避免新部署继续误解 length 停止含义。
└── C:/Users/Aa/.opensuperagent/workspaces/task_b7a10b7771314b45/
    ├── docs/requirements.md
    │   # [MODIFY] 由续跑任务按 6 个答复定稿：移除或更新遗留问题中的 Q1 至 Q6，
    │   # 固化 V1 范围、Web 形态、Python 技术栈、内置通用抓取和排除项。
    ├── CONTEXT.md
    │   # [MODIFY] 由续跑任务同步稳定术语和边界规则，只保留已确认或明示为可逆假设的内容。
    └── docs/adr/
        # [NEW，可选] 仅在定稿需要解释难以回滚决策时创建轻量 ADR，例如技术栈或内置抓取方案。
```

## Verification Plan

- 运行 `npm run typecheck`。
- 运行 `npm test`，重点确认新增诊断测试、`worker-result.test.ts`、`pizza-runtime.test.ts`、`context-compaction.test.ts` 通过。
- 通过 `GET /api/definitions` 确认 `requirements-grill` 新提示词已生效。
- 使用窄范围提示对 `task_b7a10b7771314b45` 调用 `POST /api/tasks/task_b7a10b7771314b45/continue`。
- 通过 `GET /api/tasks/task_b7a10b7771314b45` 确认任务状态、结果、journal 和交接产物；确认没有再次出现 `Response exceeded the length limit`。
- 检查 workspace 中 `docs/requirements.md` 与 `CONTEXT.md` 已按答复定稿，并确认 `requirements-review` 交接任务已生成。

## Agent Extensions

### MCP

- **codegraph**
- Purpose: 在修改前定位 `ContextRun.handleOverflow`、agent stop 处理、事件广播和调用路径，确认改动不扩散到无关模块。
- Expected outcome: 形成准确的符号与调用链清单，确认 `pi-agent` 与 `pizza-agent` 共用诊断路径，避免遗漏调用点。

### SubAgent

- **code-explorer**
- Purpose: 复核团队定义导入、测试布局、Console 续跑 API 与任务恢复路径，检查是否存在更合适的现有模式。
- Expected outcome: 给出受影响文件、测试落点和操作顺序的复核结果，确认不需要新增 API 或数据库迁移。