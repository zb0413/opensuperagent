---
name: 修复 _submit_result 参数包装导致的提交失败提示词
overview: 分析 task_6aeeb095f6a043ef 中 _submit_result 连续 19 次失败的原因：pi Agent 下模型把 JSON 包在 arguments 字段里调用工具，而系统提示词/自动续跑提示词错误示例了 CLI heredoc 语法。计划修正相关提示词与工具错误反馈，并兼容 pi/pizza 两种 Agent 类型。
todos:
  - id: fix-triage-prompts
    content: 修改三个 triage 定义 YAML 的提交格式段，移除 CLI/heredoc 示例并明确纯 JSON 顶层参数
    status: pending
  - id: fix-worker-followup-prompt
    content: 重构 loop.ts 自动续跑提示按 Agent 类型分流，并强化 Pi 工具接口说明
    status: pending
  - id: improve-pi-submit-feedback
    content: 增强 pi-agent.ts 的 _submit_result 工具描述，并在校验失败时针对 arguments 包装返回明确提示
    status: pending
  - id: add-regression-tests
    content: 补充 Pi/Pizza 提示词、续跑提醒、工具描述与参数错误反馈的回归测试
    status: pending
    dependencies:
      - fix-triage-prompts
      - fix-worker-followup-prompt
      - improve-pi-submit-feedback
  - id: verify-tests
    content: 运行 backend 相关测试，确认 Pi/Pizza 及 worker-result 行为无回归
    status: pending
    dependencies:
      - add-regression-tests
---

## 产品背景

任务 `task_6aeeb095f6a043ef` 的事件日志显示：模型在 3 个运行轮次中累计 19 次调用 `_submit_result` 提交任务结果，均因把完整 JSON 包进 `arguments` 字段而被参数校验拒绝，最终在两次自动提醒后任务失败。分析发现，部分任务提示词示例采用命令行 heredoc 写法，自动续跑提醒也固定要求调用命令行工具，与结构化工具调用方式冲突，且校验错误未指出 `arguments` 包装层的问题。

## 核心功能

- 修正三套任务分诊提示词的提交格式示例，统一为纯 JSON 对象说明，明确字段直接作为顶层参数，不使用命令行 heredoc 写法，也不包裹 `arguments` 字段。
- 自动续跑提醒按实际 Agent 运行模式生成对应提交指引，避免向结构化工具模式发送 CLI 调用文案。
- 强化 `_submit_result` 工具描述与参数校验失败反馈，在模型误用 `arguments` 包装时返回明确、可执行的正确格式提示。
- 增加回归测试，覆盖提示词文案、续跑提醒、工具描述及错误反馈，确保两种 Agent 模式均能正确提交结果且不影响原有行为。

## 技术栈

- 语言与运行时：TypeScript + Node.js（沿用现有 backend）。
- Agent 运行时：现有 Pi 结构化工具模式与 Pizza CLI 模式。
- 提示词定义：YAML Worker 定义文件。
- 测试：现有 `node:test` 与 harness（`piHarness`、`worker-result.test.ts`）。

## 实现思路

本次问题由“提示词示例与运行时接口不匹配”引发，不修改业务校验严格性，也不放宽 `RESULT_SCHEMA`。采用三层修正：

1. **统一 Worker 定义提示词**：将 `requirements-triage.yaml`、`dev-triage.yaml`、`devops-triage.yaml` 中包含命令行 heredoc 的提交示例替换为中性纯 JSON 对象示例，说明字段直接作为 `_submit_result` 的顶层参数（`outcome` / `notice` / `summary` / `handoff` 等），并注明在 Pi 模式下直接作为工具参数传入、不要包在 `arguments` 字段中、不要按 shell 命令调用；在 Pizza 模式下仍遵循系统追加的 Tool interface 说明。
2. **自动续跑提示词按 Agent 类型分流**：`backend/src/worker/loop.ts` 的 `settleRun` 已能取得任务定义，这里通过 `resolveAgentType(task.definition, this.defaultAgentType)` 解析实际 Agent 类型，并抽出导出函数 `buildResultFollowupPrompt(agentType, attempt, max)` 生成续跑提醒。Pi 模式改为要求调用 `_submit_result` 工具并传入顶层 JSON 对象，附最小示例与禁止 `arguments` 包装说明；Pizza 模式保留现有 CLI 文案，确保不回归。同时强化 `buildWorkerPrompt` 的 Pi 分支，补充顶层字段与禁止包装/命令行调用提示。
3. **工具描述与错误反馈增强**：`backend/src/session/pi-agent.ts` 中 `_submit_result` 的 `description` 与 `promptSnippet` 明确“参数是一个扁平 JSON 对象、字段位于顶层、禁止 `arguments` 包装”。在 `guardTool` 调用 `validateToolArguments` 失败时，如检测到入参仅包含字符串型 `arguments` 字段，则在错误信息后追加明确纠正提示，例如说明应直接传 `outcome`、`notice`、`summary` 等顶层字段，不要包在 `arguments` 中。保持严格校验，不做自动解包，避免掩盖其他非法参数。

该方案直接复用现有 `validateToolArguments`、`resolveAgentType`、`EventBus` 与测试 harness，不新增架构模式；运行期仅拼接少量提示词，无额外模型调用与明显性能开销。定义文件在实例启动/重载时加载，既有任务数据库中已存的定义需重新加载或新任务才生效。

## 实现注意

- 不修改 `backend/src/worker/commands.ts` 中 Pizza CLI 的帮助文本与解析逻辑，保持 Pizza 侧行为兼容。
- 提示词中避免再次出现命令行 heredoc 形式，统一使用纯 JSON 对象与字段说明，防止模型模仿错误语法。
- 校验错误提示仅包含字段名与格式纠正信息，不输出敏感数据，不新增日志噪音。
- 测试需同时覆盖 Pi 与 Pizza 分支，确认原有 Pizza CLI 文案和结构化结果提交逻辑不受影响。

## 架构设计

修改点位于“提示词来源”和“工具适配层”：

- 三个团队定义 YAML 提供任务级系统提示词，输出统一 JSON 提交规范。
- `WorkerLoop.buildWorkerPrompt` 与 `settleRun` 根据解析出的 Agent 类型，在任务提示与自动续跑提醒中注入正确接口说明。
- Pi 适配层 `pi-agent.ts` 负责工具描述与参数校验反馈；Pizza 适配层保持 CLI 解析不变。
- 校验模块 `tool-validation.ts` 继续作为统一校验入口，仅增强错误提示文本。

## 目录结构

```
backend/
├── teams/
│   ├── requirements/
│   │   └── definitions/
│   │       └── requirements-triage.yaml   # [MODIFY] 替换提交格式段：移除命令行 heredoc 示例，改为纯 JSON 对象格式，明确字段为 _submit_result 顶层参数、禁止 arguments 包装与 shell 调用
│   ├── developer/
│   │   └── definitions/
│   │       └── dev-triage.yaml            # [MODIFY] 同步修正提交格式示例与说明，保持与 requirements-triage 一致的中性 JSON 表述
│   └── devops/
│       └── definitions/
│           └── devops-triage.yaml         # [MODIFY] 同步修正提交格式示例与说明，确保 handoff 示例以顶层 JSON 字段呈现
├── src/
│   ├── worker/
│   │   └── loop.ts                        # [MODIFY] 新增并导出 buildResultFollowupPrompt，按 Agent 类型生成自动续跑提示；强化 buildWorkerPrompt 的 Pi 分支（顶层 JSON 字段、禁止 arguments 包装、禁止命令行调用）
│   └── session/
│       └── pi-agent.ts                    # [MODIFY] 更新 _submit_result 的 description/promptSnippet；在 guardTool 参数校验失败且检测到 arguments 包装时追加明确格式纠正提示
└── test/
    ├── pi-runtime.test.ts                 # [MODIFY] 增加 Pi 工具描述、提示词与续跑提醒格式断言，以及 arguments 包装错误的反馈断言
    └── worker-result.test.ts              # [MODIFY] 补充 Pi/Pizza 自动续跑提醒分支测试，验证 Pizza CLI 文案保持兼容
```

## 关键接口

新增导出辅助函数用于生成自动续跑提示，便于单元测试覆盖两种 Agent 模式：

`buildResultFollowupPrompt(agentType: AgentType, attempt: number, max: number): string`

输入当前 Agent 类型与提醒次数，输出包含正确 `_submit_result` 调用方式的自动续跑提示文本；Pi 模式要求直接传顶层 JSON 对象并禁止 `arguments` 包装，Pizza 模式保留 CLI 调用说明。