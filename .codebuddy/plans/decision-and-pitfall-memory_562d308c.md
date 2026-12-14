---
name: decision-and-pitfall-memory
overview: 在现有 workspace Agent 记忆体系上新增决策记忆与踩坑记忆：启动前确定性汇总注入决策，错误发生时低耦合查询并通过 steer/下轮提示注入踩坑经验；保持业务层无感知。
todos:
  - id: schema-kind-migration
    content: 用 [subagent:code-explorer] 复核后新增 kind 迁移并生成 client
    status: completed
  - id: memory-kind-service
    content: 扩展仓储与服务：kind 过滤、决策汇总、踩坑召回
    status: completed
    dependencies:
      - schema-kind-migration
  - id: memory-tools
    content: 用 [mcp:codegraph] 定位调用点并新增决策/踩坑工具
    status: completed
    dependencies:
      - memory-kind-service
  - id: runtime-hooks
    content: 实现错误指纹、去重限流与启动汇总钩子
    status: completed
    dependencies:
      - memory-kind-service
  - id: runtime-wiring
    content: 在 Pi/Pizza 接线 steer 与下轮系统提示注入
    status: completed
    dependencies:
      - runtime-hooks
      - memory-tools
  - id: management-ui
    content: 管理端展示决策/踩坑分类并透传 kind
    status: completed
    dependencies:
      - schema-kind-migration
  - id: tests-validation
    content: 补齐单测与运行时测试并验证兼容性
    status: completed
    dependencies:
      - runtime-wiring
      - management-ui
---

## 产品概述

在现有工作区记忆能力之上，将记忆管理拆分为「决策记忆」与「踩坑记忆」两类专门记忆，由记忆层统一负责写入、汇总、召回与注入，业务层无需感知记忆管理的存在。

## 核心功能

- **决策记忆**：模型在确认决策后通过专用工具落库；Agent 启动/每轮运行前，按工作区把决策先汇总成简短要点再注入，越新的决策优先级越高，同一主题只保留最新结论，防止执行方向错误与决策反复变更。
- **踩坑记忆**：模型在解决错误后通过专用工具记录「错误现象 + 有效规避方式」；发生错误时按错误指纹召回相关经验，在当前运行中即时提示，并纳入下一轮上下文，避免重复走上失败路径、复用已有经验。
- **低耦合接入**：两类记忆的汇总、查询、去重、限流与注入文本全部收敛在记忆模块；运行时仅做极薄的钩子接线，任务与业务提示词保持不变。
- **兼容与可管理**：原有通用记忆及其工具、接口、管理页面继续可用；新增分类可在管理端查看；无决策/踩坑记忆时行为与现状完全一致；内容写入与日志均遵循脱敏规则。

## 技术栈

沿用现有工程栈：Node.js + TypeScript（ESM）、Prisma（SQLite / PostgreSQL 双 provider）、Pi 1.7.0 与 Pizza 0.5.2 运行时 SDK、node:test 测试。决策汇总为纯确定性算法，不引入模型调用或新依赖。

## 实现思路

采用「数据分类 → 领域逻辑 → 显式工具 → 运行时钩子」四层结构：

- 数据层在 `agent_memories` 增加 `kind`（`fact` 默认 / `decision` / `pitfall`）与 `(workspace_key, kind, updated_at)` 索引，复用主库与现有仓储装配。
- 领域逻辑层新增决策汇总与踩坑召回两个模块，封装排序、去重、预算和文本生成；服务层暴露专用方法，通用 `buildPromptBlock` 保持不变。
- 工具层新增 `memory_decision_save`、`memory_pitfall_save`，与现有工具共用执行器、参数校验、脱敏和日志净化链路。
- 运行时钩子层监听工具/运行错误，生成踩坑提示并通过 SDK 官方 `steer` 当轮注入，同时缓存到下一轮系统提示。

关键决策与权衡：

1. 扩展现有表加 `kind`，而非新建表：迁移面更小、查询分支更少；唯一键仍为 `(workspaceKey, key)`，决策/踩坑用 `decision:`、`pitfall:` 前缀隔离主题。
2. 确定性聚合而非 LLM 摘要：零额外延迟与成本、结果可预测；时间权重主导，重要度/使用次数为次要因子，同主题由 upsert 天然只保留最新决策。
3. 当轮 `steer` + 下轮系统提示，而非手工追加消息：Pizza 每轮要求唯一带 `run:<id>` 收据的 `USER_MESSAGE`，手工 append 会破坏收据校验；`steer` 在工具执行后、下一次模型调用前投递，能真正阻止同一轮重复试错。
4. 记忆逻辑全部留在 `backend/src/memory/`，两个 session adapter 只新增少量接线代码，避免污染 router/worker/watchdog 提示词与任务代码。

性能与可靠性：查询走新索引，候选上限 200 条，内存评分 O(n) 且 n≤200；决策摘要按工作区缓存并在写入/更新/删除时失效；错误按「runId + 错误指纹 + 踩坑 id」去重并限制每轮注入次数，避免 steer 风暴；注入内容有条数与字符预算。

## 实现注意事项

- 复用 `normalizeWorkspaceKey`、现有 `redact`、工具参数/结果脱敏与 `guardTool`，不重复实现。
- 忽略 `memory_*` 工具自身的错误，防止记忆链路递归触发。
- 不改手写生成代码；仅通过 `cd backend && npm run prisma:generate` 更新双 provider client。
- 无决策/踩坑记忆时，注入块为空，提示词与当前行为逐字一致，保证向后兼容。
- 错误摘要先归一化（去除路径、ID、时间戳、数字）再生成指纹，日志只记录数量与错误类别，不落完整内容。
- Pi 侧 `before_agent_start` 在 loader 创建时就注册，需通过可变变量读取每轮计算好的注入块；Pizza 侧复用 `dynamicSystemPrompt` + `resourceLoader.reload()` 现有路径。

## 架构设计

```mermaid
flowchart TB
  subgraph MEM[backend/src/memory]
    TOOLS[决策/踩坑专用工具] --> SERVICE[AgentMemoryService]
    DEC[DecisionMemory 确定性汇总] --> SERVICE
    PIT[PitfallMemory 错误指纹召回] --> SERVICE
    HOOK[RuntimeHooks 错误监听/去重/文本] --> PIT
  end
  SERVICE --> REPO[AgentMemoryRepo]
  REPO --> DB[(agent_memories.kind)]
  HOOK -->|当轮 steer| PI[Pi AgentSession.steer]
  HOOK -->|当轮 steer| PZ[Pizza Facade.steer]
  DEC -->|下轮系统提示| PI
  HOOK -->|下轮系统提示| PZ
  PI -.薄接线.-> PIAD[session/pi-agent.ts]
  PZ -.薄接线.-> PZAD[session/pizza-agent.ts]
```

数据流：

1. 模型显式调用决策/踩坑工具 → 记忆服务校验、脱敏、按前缀写入主库 → 决策缓存失效。
2. 每轮 prompt 前，钩子读取决策汇总 + 暂存踩坑块 → 追加到系统提示。
3. 工具错误事件 → 钩子生成错误指纹 → 召回踩坑 → 当轮 `steer` 注入，并暂存供下一轮使用。

## 目录结构

```text
d:/my_git/opensuperagent/
├── backend/
│   ├── prisma/
│   │   ├── sqlite/schema.prisma                         # [MODIFY] AgentMemory 增加 kind 字段与 workspace_kind 索引。
│   │   ├── sqlite/migrations/20260101000011_agent_memory_kind/migration.sql
│   │   │                                                 # [NEW] ALTER TABLE 增加 kind 默认 fact 并建索引。
│   │   ├── postgresql/schema.prisma                     # [MODIFY] 与 SQLite 保持字段/索引一致。
│   │   └── postgresql/migrations/20260101000011_agent_memory_kind/migration.sql
│   │                                                     # [NEW] PostgreSQL 版 ALTER TABLE 与 DESC 索引。
│   ├── src/
│   │   ├── generated/prisma-sqlite/                     # [MODIFY] 由 prisma:generate 生成，不手写。
│   │   ├── generated/prisma-postgresql/                 # [MODIFY] 由 prisma:generate 生成，不手写。
│   │   ├── storage/repos/agent-memories.ts              # [MODIFY] Record 增加 kind；save/listCandidates/listAll 支持 kind 过滤与索引查询。
│   │   ├── memory/
│   │   │   ├── types.ts                                 # [NEW] AgentMemoryKind、DecisionInput、PitfallInput、错误指纹等共享类型。
│   │   │   ├── service.ts                               # [MODIFY] 增加 kind 透传、决策汇总/缓存失效、踩坑召回与提示块方法。
│   │   │   ├── tools.ts                                 # [MODIFY] 新增两个专用工具 schema、执行分支与日志净化。
│   │   │   ├── pi-extension.ts                          # [MODIFY] before_agent_start 合并决策/踩坑注入块，支持可变 getter。
│   │   │   ├── decision-memory.ts                       # [NEW] 确定性汇总：时间加权、同主题最新、条数/字符预算、摘要生成。
│   │   │   ├── pitfall-memory.ts                        # [NEW] 错误归一化指纹、召回评分、提示文本构建。
│   │   │   └── runtime-hooks.ts                         # [NEW] 错误事件接入、去重/限流、steer 文本与下一轮暂存块。
│   │   ├── session/
│   │   │   ├── pi-agent.ts                              # [MODIFY] 构造钩子；subscribe 错误时调用 onToolError；prompt 注入 steer 与系统提示。
│   │   │   └── pizza-agent.ts                           # [MODIFY] 同样接线 facade.steer 与 dynamicSystemPrompt，保留 USER_MESSAGE 收据校验。
│   │   └── api/server.ts                                # [MODIFY] 记忆接口透传 kind，保持原有路由不变。
│   └── test/
│       ├── memory.test.ts                               # [MODIFY] 覆盖 kind 保存/过滤、通用记忆行为不变。
│       ├── decision-pitfall.test.ts                     # [NEW] 覆盖时间权重、同主题覆盖、字符预算、错误指纹召回、去重与注入上限。
│       ├── pi-runtime.test.ts                           # [MODIFY] 验证工具错误后 steer 文本与决策汇总注入。
│       └── pizza-runtime.test.ts                        # [MODIFY] 验证 facade.steer 与下轮系统提示含踩坑块且不破坏收据。
└── frontend/src/
    ├── api.ts                                           # [MODIFY] 记忆类型与请求参数增加可选 kind。
    ├── pages/MemoryPage.tsx                             # [MODIFY] 按 kind 展示分类标识。
    └── components/MemoryEditorDialog.tsx                # [MODIFY] 分类只读展示，不改动保存流程。
```

## 关键代码结构

```ts
export type AgentMemoryKind = "fact" | "decision" | "pitfall";

export interface MemoryRuntimeHooks {
  onToolError(input: { toolName: string; errorText: string; runId: string }): void;
  buildStartupBlock(): Promise&lt;string&gt;;
  consumePendingPitfallBlock(): string;
}
```

```ts
class AgentMemoryService {
  saveDecision(input: DecisionInput): Promise&lt;AgentMemoryRecord&gt;;
  buildDecisionBlock(input: { workspaceKey: string; maxChars?: number }): Promise&lt;string&gt;;
  savePitfall(input: PitfallInput): Promise&lt;AgentMemoryRecord&gt;;
  recallPitfalls(input: PitfallQuery): Promise&lt;AgentMemoryRecord[]&gt;;
}
```

## Agent Extensions

### SubAgent

- **code-explorer**
- Purpose: 实现前复核双 provider 迁移写法、`agent_memories` 仓储装配，以及 Pi/Pizza 的错误事件与 steer 注入点。
- Expected outcome: 输出最终改动清单与调用链确认，避免遗漏 hook 接线或迁移文件。

### MCP

- **codegraph**
- Purpose: 定位 `executeMemoryTool`、`buildPromptBlock`、`MEMORY_CHAT_TOOLS` 的符号引用与调用路径。
- Expected outcome: 确认新增工具与注入块的所有接入点，保证低耦合且不破坏现有调用方。