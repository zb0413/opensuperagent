---
name: agent-type-pi-support
overview: 为 supervisor 配置与 worker 定义新增 agent_type（默认 pizza），并以进程内嵌入 Pi Agent SDK 的方式新增 pi 类型，复用现有 tools/skills/cli 字段映射，同时让会话工厂按 agent_type 选择 pizza 或 pi 实现。
todos:
  - id: agent-type-config
    content: 使用 [mcp:codegraph] 复核调用链，新增 agent_type 类型、配置和校验
    status: completed
  - id: seed-definitions
    content: 更新配置示例、实际配置与所有 worker 定义文件
    status: completed
    dependencies:
      - agent-type-config
  - id: pi-facade
    content: 新增 pi-agent.ts，实现内嵌 Pi 会话、工具映射、skills 和结果提交
    status: completed
    dependencies:
      - agent-type-config
  - id: receipt-recovery
    content: 新增 Run 凭据迁移和仓储，改造 Run 恢复读取
    status: completed
    dependencies:
      - pi-facade
  - id: dispatch-wiring
    content: 新增工厂分发，并在 app、router、watchdog、worker 传递 agent_type
    status: completed
    dependencies:
      - pi-facade
      - receipt-recovery
  - id: tests-verify
    content: 补充配置、定义、Pi 运行时和打包验证测试
    status: completed
    dependencies:
      - dispatch-wiring
      - seed-definitions
---

## 用户要求

- 为 supervisor 配置和 worker 定义新增 `agent_type`，默认值为 `pizza`。
- 新增 `pi` 执行类型：`supervisor.agent_type` 作为 router、watchdog、worker 的全局默认；worker 定义中的 `agent_type` 优先；未声明时回退到全局默认，最终默认 `pizza`。
- `pi` 类型复用现有 `tools`、`skills`、`cli` 配置：文件读写编辑映射为 Pi 工具，技能映射为 Pi skills，`cli.allowShell` 控制 shell 或 PowerShell 命令执行。
- 保持现有 `pizza` 行为完全兼容；旧配置、旧 worker 定义在不声明 `agent_type` 时继续按 `pizza` 工作。
- 保持现有任务执行语义：Run 状态流转、任务结果提交、事件流、停止/中止、异常恢复、工具参数校验和敏感信息脱敏均不回退。

## 核心功能

- 可配置的 agent 类型选择与按 worker 覆盖。
- 两种会话执行后端共存：`pizza` 与 `pi`。
- `pi` 支持文件工具、技能加载、受控 CLI 和结构化任务结果提交。
- 配置、种子定义、测试与打包验证同步更新。

## 技术栈选择

- 沿用现有后端技术栈：Node.js、TypeScript、ESM、zod、yaml、现有 Store/EventBus/WorkerControls/RouterTools 架构。
- 新增运行时依赖：`@earendil-works/pi-agent-core`、`@earendil-works/pi-coding-agent`、`@earendil-works/pi-ai`；同时加入根 `package.json` 与 `backend/package.json`，与 `@tomsun28/pizza` 的依赖维护方式保持一致。
- Pi 包要求 Node.js `>=22.19.0`，而当前两个 `package.json` 为 `>=22.13.0`；计划中同步提升 engines，避免发布后出现运行时版本不匹配。

## 实现方案

整体策略是把现有单一 `FacadeFactory` 改造成按 `agent_type` 分发的工厂，不改变 `SessionManager`、Run、Inbox、Task 的核心状态机。`pizza` 继续走现有 `createPizzaFacadeFactory`；`pi` 新增同签名工厂，复用当前依赖注入结构、事件总线、模型解析和任务结果控制。

关键决策：

- **配置优先级**：worker 定义显式 `agent_type` 优先，其次 `supervisor.agent_type`，最后 `pizza`。种子定义显式写 `pizza`，但导入器保留字段可选，避免旧定义无法享受 supervisor 全局默认值。
- **内嵌 SDK**：按用户确认，不启动 `pi` 子进程；在 Node 进程内使用 Pi SDK。Pi 依赖采用动态导入或首次创建 `pi` 会话时加载，避免默认 `pizza` 启动路径承受额外初始化开销。
- **复用现有抽象**：`SessionFacadeHandle` 保持不变；新增 `agentType` 作为 `FacadeFactory` 和 `SessionManager.open()` 的输入参数。这样 router、watchdog、worker 都能用同一套 Run 控制和中止接口。
- **能力映射**：`_read`、`_write`、`_edit` 映射为 Pi 内置工具；`_skill` 通过 Pi 的 skills 加载与提示注入实现；`cli.allowShell` 为真时按平台启用 `bash` 或 `powershell`。`_submit_result` 改为 Pi 的结构化工具，仍调用 `WorkerControls.submitResult`，复用现有结果 schema 与幂等键。
- **可靠性**：Pi 自有 session 存储不能替代 Pizza 的 `USER_MESSAGE` 幂等凭据，因此新增 OSA 侧 Run 凭据表和仓储，供 `SessionManager.recoverIncomplete()` 统一判断提交、完成、失败、中止状态。
- **并发安全**：Pi 工具执行配置为顺序模式，并对文件变更使用 Pi 的 mutation queue 语义，保持与现有 Pizza 工具串行化策略一致，降低同 Task 多工具竞态风险。

```mermaid
flowchart TD
  A[supervisor agent_type] --> D[agent type resolver]
  B[worker definition agent_type] --> D
  D --> E[SessionManager.open agentType]
  E --> F{agentType}
  F -->|pizza| G[Pizza facade]
  F -->|pi| H[Pi facade]
  H --> I[Pi tools and skills]
  H --> J[submit result tool]
  H --> K[agent run receipt]
  K --> L[recovery check]
```

## 实现注意事项

- 不重构无关业务逻辑；所有改动围绕配置解析、定义校验、会话工厂选择、Pi 会话适配、恢复凭据和测试。
- `config.agent.engine` 当前只接受 `pizza`；保留为兼容字段，必要时映射为 `supervisor.agent_type`，新配置以 `supervisor.agent_type` 为准，避免旧配置启动失败。
- 日志继续使用现有 EventBus 和 `settings.redact()`，不得输出 API key、完整请求体或大 payload；工具结果摘要保持截断。
- 热切换 agent 类型不作为本次目标；同一 owner 的 facade 已缓存时，修改配置需重启进程生效，文档中说明即可。
- 模型配置按 Run 快照一次，路由与 worker 继续使用现有 `settings.resolve()` 和 provider 配置，不在 Pi 中另建凭证体系。
- 测试使用本地 mock LLM，不访问真实模型服务，不依赖全局 `pi` CLI。

## 目录结构

本次修改集中在后端配置、定义、会话工厂、Pi 适配、恢复凭据和测试；无需前端 UI 改动。

```text
project-root/
├── package.json
│   # [MODIFY] 提升 Node engines 到 >=22.19.0；新增 Pi 运行时依赖；保持发布依赖与 backend 一致。
├── backend/package.json
│   # [MODIFY] 提升 engines；新增 Pi 依赖；增加 test:pi 脚本。
├── scripts/verify-npm-package.mjs
│   # [MODIFY] 校验 Pi 依赖随包安装；默认 pizza 冒烟保持不变；验证报告补充 agent type 信息。
├── README.md
│   # [MODIFY] 说明 supervisor.agent_type、worker agent_type、pi 支持范围和 Node 版本要求。
├── README.en.md
│   # [MODIFY] 同步英文配置与 agent_type 文档。
├── backend/config.yaml
│   # [MODIFY] supervisor 段增加 agent_type: pizza。
├── backend/config.example.yaml
│   # [MODIFY] supervisor 段增加 agent_type: pizza 和可选值说明。
├── backend/seed/definitions/backend.json
│   # [MODIFY] 增加 agent_type: "pizza"，保留 tools/skills/cli。
├── backend/seed/definitions/backend.yaml
│   # [MODIFY] 增加 agent_type: pizza，保留现有能力字段。
├── backend/seed/definitions/coding.json
│   # [MODIFY] 增加 agent_type: "pizza"，保持 JSON 定义与 YAML 对齐。
├── backend/seed/definitions/coding.yaml
│   # [MODIFY] 增加 agent_type: pizza，保持 YAML 优先规则。
├── backend/seed/definitions/data.json
│   # [MODIFY] 增加 agent_type: "pizza"。
├── backend/seed/definitions/data.yaml
│   # [MODIFY] 增加 agent_type: pizza。
├── backend/seed/definitions/docs.json
│   # [MODIFY] 增加 agent_type: "pizza"。
├── backend/seed/definitions/docs.yaml
│   # [MODIFY] 增加 agent_type: pizza。
├── backend/seed/definitions/frontend.json
│   # [MODIFY] 增加 agent_type: "pizza"。
├── backend/seed/definitions/frontend.yaml
│   # [MODIFY] 增加 agent_type: pizza。
├── backend/seed/definitions/ops.json
│   # [MODIFY] 增加 agent_type: "pizza"。
├── backend/seed/definitions/ops.yaml
│   # [MODIFY] 增加 agent_type: pizza。
├── backend/seed/definitions/qa.json
│   # [MODIFY] 增加 agent_type: "pizza"。
├── backend/seed/definitions/qa.yaml
│   # [MODIFY] 增加 agent_type: pizza。
├── backend/seed/definitions/research.json
│   # [MODIFY] 增加 agent_type: "pizza"。
├── backend/seed/definitions/research.yaml
│   # [MODIFY] 增加 agent_type: pizza。
├── backend/seed/definitions/review.json
│   # [MODIFY] 增加 agent_type: "pizza"。
├── backend/seed/definitions/review.yaml
│   # [MODIFY] 增加 agent_type: pizza。
├── backend/seed/definitions/triage.json
│   # [MODIFY] 增加 agent_type: "pizza"。
├── backend/seed/definitions/triage.yaml
│   # [MODIFY] 增加 agent_type: pizza。
├── backend/src/types.ts
│   # [MODIFY] 新增 AgentType 类型；WorkerDefinitionSpec 增加可选 agent_type；保持 Task 定义兼容。
├── backend/src/agent-type.ts
│   # [NEW] 集中定义 agent_type 校验和解析：worker 显式值优先，其次全局默认，最后 pizza。
├── backend/src/config.ts
│   # [MODIFY] ConfigSchema 增加 supervisor.agent_type；兼容并弱化 agent.engine；导出解析后的默认 agent 类型。
├── backend/src/catalog/import.ts
│   # [MODIFY] 定义导入时校验 agent_type；允许缺省以触发 supervisor 默认；保持 JSON/YAML 覆盖顺序。
├── backend/src/storage/repos/catalog.ts
│   # [MODIFY] upsertDefinition 校验并持久化 agent_type，兼容旧库中的无字段定义。
├── backend/src/worker/definition.ts
│   # [MODIFY] 增加 agent_type 合法性校验；保留现有 tools 和 cli 校验；为 pi 能力映射提供统一校验入口。
├── backend/src/session/manager.ts
│   # [MODIFY] FacadeFactory 和 open() 增加 agentType；恢复逻辑同时读取 Pizza 凭据和新 OSA Run 凭据。
├── backend/src/session/pizza-agent.ts
│   # [MODIFY] 适配新的工厂输入签名；保持现有 pizza 行为、工具守卫、事件映射和重定向清理。
├── backend/src/session/pi-agent.ts
│   # [NEW] Pi 内嵌会话工厂：动态加载 Pi SDK，配置模型运行时、工具白名单、技能、结构化提交工具、事件映射、中止和释放。
├── backend/src/session/factory.ts
│   # [NEW] 按 agentType 分发 pizza 或 pi facade；统一 ensureRuntime 入口，避免调用方感知差异。
├── backend/src/session/index.ts
│   # [MODIFY] 导出 pi factory、dispatch factory 和 agent runtime 初始化入口。
├── backend/src/app.ts
│   # [MODIFY] 构造并注入分发工厂；engineMode 扩展为实际 agent 类型；启动时按选择初始化运行时。
├── backend/src/api/server.ts
│   # [MODIFY] 系统状态接口返回当前默认 agent 类型，保持 engine 字段兼容。
├── backend/src/router/loop.ts
│   # [MODIFY] router 会话传入 supervisor 默认 agentType。
├── backend/src/watchdog/index.ts
│   # [MODIFY] watchdog 会话传入 supervisor 默认 agentType。
├── backend/src/worker/loop.ts
│   # [MODIFY] worker 会话传入解析后的 agentType；按类型生成 pizza 或 pi 的工具使用提示词。
├── backend/src/worker/commands.ts
│   # [MODIFY] 导出结果参数解析和校验函数，供 Pizza CLI 命令与 Pi 结构化工具复用。
├── backend/src/storage/migrations.ts
│   # [NEW/MODIFY] 新增 agent_run_receipts 表迁移，记录 Pi Run 提交和结束状态。
├── backend/src/storage/repos/agent-receipts.ts
│   # [NEW] 提供 Run 凭据的创建、完成、失败、中止和查询方法。
├── backend/src/storage/index.ts
│   # [MODIFY] 注册 agentReceipts 仓储。
├── backend/test/config.test.ts
│   # [MODIFY] 覆盖 supervisor.agent_type 默认值、显式 pi、旧 agent.engine 兼容和非法值拒绝。
├── backend/test/runtime-config.test.ts
│   # [MODIFY] 覆盖运行时配置解析到 agent 类型的结果。
├── backend/test/catalog.test.ts
│   # [MODIFY] 覆盖定义导入、持久化和读取时保留 agent_type。
├── backend/test/yaml-seed.test.ts
│   # [MODIFY] 覆盖 YAML/JSON 种子定义的 agent_type 与覆盖顺序。
├── backend/test/storage.test.ts
│   # [MODIFY] 覆盖新 Run 凭据表的迁移和仓储行为。
├── backend/test/pizza-runtime.test.ts
│   # [MODIFY] 确认默认 pizza 路径无回归，engineMode 断言兼容新类型。
├── backend/test/pi-runtime.test.ts
│   # [NEW] 使用 mock LLM 验证 pi 会话可加载技能、调用文件工具、执行受控 shell、提交结果并正确中止。
└── backend/test/helpers/pizza.ts
    # [MODIFY] 测试 harness 支持创建 pi 类型定义和配置，复用现有 fixture server。
```

## MCP

- **codegraph**
- Purpose: 复核 agent_type 涉及的类型、工厂、SessionManager.open、恢复链路和测试调用点。
- Expected outcome: 输出完整调用路径和影响文件清单，确保分发工厂与恢复凭据改造无遗漏。