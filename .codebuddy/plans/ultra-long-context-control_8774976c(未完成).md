---
name: ultra-long-context-control
overview: 为 OpenSuperAgent 增加 OSA 层的超长上下文控制能力：token 使用可观测、工具输出上限、对话压缩/摘要、worker 历史智能裁剪及超长错误优雅降级。
todos:
  - id: define-context-control-config
    content: Use [mcp:codegraph] 梳理影响面并新增上下文控制配置
    status: pending
  - id: build-context-controller
    content: 新建 context 模块实现估算、限幅与压缩卡
    status: pending
    dependencies:
      - define-context-control-config
  - id: integrate-bounded-inputs
    content: 在运行时与记忆服务接入限幅和动态预算
    status: pending
    dependencies:
      - build-context-controller
  - id: add-token-observability
    content: 填充 Run 用量字段并发出上下文指标事件
    status: pending
    dependencies:
      - build-context-controller
  - id: graceful-overflow-and-rotation
    content: 实现 length 溢出降级、续跑与会话轮换灰度
    status: pending
    dependencies:
      - integrate-bounded-inputs
      - add-token-observability
  - id: tests-and-docs
    content: Use [subagent:code-explorer] 校验覆盖并补齐测试文档
    status: pending
    dependencies:
      - graceful-overflow-and-rotation
---

## 用户诉求

- 弄清 OpenSuperAgent 当前"上下文管理"到底由谁控制、控制到什么程度。
- 给出一套可落地的"超长上下文"控制方案，先形成计划，确认后再实施。

## 产品概述

在不改变现有代理运行流程的前提下，为系统补上一层上下文治理能力：能够观测每次运行的上下文占用，限制单次工具输出与历史输入的体积，在上下文接近上限时自动压缩为精简状态卡，并在触顶时优雅续跑而非直接失败。默认保持向后兼容，高风险能力以配置开关灰度启用。

## 核心功能

- 上下文占用可见：在既有运行记录与事件流中展示估算 token 与可用时的真实 token。
- 输入有上限：工具输出按字符/行数限幅并保留头尾关键信息，历史输入按预算去重裁剪。
- 记忆按预算注入：工作区记忆、决策记忆、踩坑记忆根据剩余上下文动态调整注入量。
- 超长压缩与续跑：接近阈值时生成"压缩状态卡"并持久化，触顶时按策略续跑或裁剪重试。
- 可配置策略：阈值、限幅、超限行为、会话轮换均通过配置控制，默认安全。

## Tech Stack Selection

- 沿用现有后端技术栈：Node.js + TypeScript，Zod 配置校验，Prisma 数据模型，既有测试目录 `backend/test/*.test.ts`。
- 不引入新的分词依赖；采用"可配置字符/令牌换算比"的估算方式，真实用量仅在 SDK 事件可用时 opportunistic 捕获。
- 继续复用现有 SDK（Pizza / Pi）作为对话历史的实际持有者，不改写其内部消息数组。

## Implementation Approach

策略：把上下文控制拆成"估算 → 限幅 → 压缩 → 降级"四层，全部落在 OSA 可掌控的边界（system prompt、用户 prompt、记忆块、工具结果副本、运行配置）内。

高层流程：

1. 每次 Run 组装提示前，用估算器计算 system prompt + 用户 prompt + 记忆块的总占用。
2. 未超阈值时，按剩余预算注入记忆块、用限幅后的工具输出与历史输入。
3. 超阈值时，调用压缩器把"决策 + 踩坑 + 待办要求 + 活动操作状态"生成压缩卡，持久化为 `AgentMemory` 并注入 system prompt，标记更早历史已被取代。
4. 若 `stop_reason === "length"` 或上下文溢出，按 `onOverflow` 策略处理：`error`（现状）/ `resume`（生成续跑卡并用 `preserveBudgetWork()` 保留工作区产物）/ `retry_trimmed`（裁剪预算后重试一次）。

关键决策与取舍：

- **字符估算替代精确分词**：上下文治理本身是启发式护栏，精确 token 需要新增依赖且每次调用有 CPU 开销；用可配置比例足以做阈值判断，且对中英文分别可调。瓶颈仅是少量字符串长度计算，接近 O(n) 且 n 为 prompt 文本长度，可忽略。
- **软压缩而非改写 SDK 历史**：尚无证据表明 SDK 暴露受支持的 compaction API；用"压缩卡 + 记忆持久化 + 续跑"等价于压缩效果，且不侵入外部 SDK。代价是 SDK 存储的原始历史不会立即缩小，真正释放依赖会话轮换（feature flag 灰度）。
- **头尾保留截断**：相比当前 `.slice()` 直接切断，保留头部（结构/要求）与尾部（最新状态/错误），中间插入截断标记，降低语义截断风险。
- **YAGNI**：不做 token 计费、不做多会话全局压缩、不改前端视觉体系。

```mermaid
flowchart TD
  A[Run 开始] --> B[组装 system prompt]
  B --> C[ContextController 估算占用]
  C --> D{超过压缩阈值?}
  D -- 否 --> E[按剩余预算注入记忆块]
  D -- 是 --> F[生成压缩卡 CompactionCard]
  F --> G[持久化到 AgentMemory 并注入]
  G --> E
  E --> H[限幅工具输出与历史输入]
  H --> I[调用 SDK facade.prompt]
  I --> J{stop_reason length 或溢出?}
  J -- 是 --> K[onOverflow 策略: 续跑或裁剪重试]
  J -- 否 --> L[记录 token 估算与真实用量]
```

## Implementation Notes

- **复用既有模式**：动态 system prompt 继续走 `dynamicSystemPrompt + facade.resourceLoader.reload()`（Pizza `pizza-agent.ts:567-581`）与 `before_agent_start` 钩子（Pi `pi-extension.ts:51-66`）；续跑复用 `worker/loop.ts:228-260` 的 `preserveBudgetWork()`；记忆排序复用 `memory/service.ts:248-284` 与 `rankDecisions/rankPitfalls`。
- **日志与脱敏**：新指标事件沿用现有 `deps.events.emit()` 与 `redact()` / `logValue()` / `sanitizeMemoryTool*()`；禁止记录完整 prompt 或密钥，工具结果摘要继续使用 `summarize()` 风格限长。
- **性能**：估算只遍历已拼好的字符串一次；记忆块缓存沿用 `buildDecisionBlock()` 的 per-workspace cache，避免每 Run 重复计算；工具输出限幅在原地处理，不额外复制大对象。
- **向后兼容**：新增配置全部带默认值；`enabled` 与 `sessionRotation` 默认关闭或保守值，先观测再启用；`onOverflow` 默认 `error` 以保持现有行为。
- **爆炸半径**：不修改 SDK 内部、不改 Prisma schema（`Run.inputTokens/outputTokens` 已存在），不改既有 API 契约；前端仅在需要展示指标时做向后兼容的可选字段扩展。

## Architecture Design

- 新增 `backend/src/context/` 作为上下文治理单一职责模块，被 Router/Worker 运行时与记忆服务共同依赖。
- 数据流：配置解析 → `ContextController`（估算 + 预算分配 + 限幅 + 压缩卡）→ 两个运行时注入点 → SDK 执行 → 用量回落写入 `Run` 与事件流。
- 与现有模块关系：配置来自 `settings/store.ts` + `config.ts`；持久化复用 `AgentMemory` 仓储；用量写入复用 `storage/repos/sessions.ts`；超限续跑复用 worker 的 `preserveBudgetWork()`。

## Directory Structure

```
d:/my_git/opensuperagent/backend/
├── src/
│   ├── context/
│   │   ├── types.ts                 # [NEW] ContextControlConfig / ContextEstimate / CompactionCard 类型定义，供配置、控制器与运行时共享。
│   │   ├── context-control.ts       # [NEW] 核心纯函数：estimateTokens、capText（头尾保留）、buildWorkerHistory（去重+预算）、resolveBudgets、createContextController。
│   │   └── compactor.ts             # [NEW] buildCompactionCard（聚合决策/踩坑/待办/操作状态）与 persistCard（写入 AgentMemory），生成注入用文本。
│   ├── settings/
│   │   └── store.ts                 # [MODIFY] 新增 ContextControlSchema 并挂入 Settings Schema，导出类型；maxTokens/contextWindow 保持原样。
│   ├── config.ts                    # [MODIFY] ConfigSchema 增加 context_control 段及 contextControl() 解析器与默认值。
│   ├── config.yaml                  # [MODIFY] 增加带注释的 context_control 默认配置块。
│   ├── storage/
│   │   └── repos/sessions.ts        # [MODIFY] 新增 recordTokenUsage(runId, input, output)，填充 Run 已存在的 inputTokens/outputTokens 字段。
│   ├── worker/
│   │   └── loop.ts                  # [MODIFY] 用 buildWorkerHistory 替换第 132-164 行的朴素截断；接入 onOverflow 续跑/重试分支。
│   ├── session/
│   │   ├── pizza-agent.ts           # [MODIFY] 在 prompt() 第 557-651 行接入控制器：注入压缩卡、限幅工具结果副本、捕获用量、处理 length 溢出。
│   │   └── pi-agent.ts              # [MODIFY] 在 prompt() 第 544-620 行与 pi-extension 钩子做同等接入。
│   ├── memory/
│   │   ├── service.ts               # [MODIFY] buildPromptBlock 接受可选剩余预算参数，MEMORY_LIMITS 作为上限不变。
│   │   ├── decision-memory.ts       # [MODIFY] buildDecisionBlock 接受动态预算。
│   │   └── pitfall-memory.ts        # [MODIFY] buildPitfallBlock 接受动态预算。
│   └── api/
│       └── server.ts                # [MODIFY] 可选：在运行/事件响应中暴露 token 估算与真实用量指标（向后兼容字段）。
├── test/
│   ├── context-control.test.ts      # [NEW] 覆盖估算、头尾截断、历史去重预算、压缩卡生成、溢出策略分支。
│   ├── settings.test.ts             # [MODIFY] 校验 ContextControlSchema 默认值与边界。
│   ├── config.test.ts               # [MODIFY] 校验 context_control 解析与默认值。
│   └── memory.test.ts              # [MODIFY] 校验动态预算下的记忆块仍不超限。
├── config.yaml                      # [MODIFY] 同 src/config.yaml（若仓库仅一份配置，按实际路径调整）。
└── README.md                        # [MODIFY] 补文档：现有控制手段说明 + 新增 context_control 配置项与运维建议。
d:/my_git/opensuperagent/frontend/src/
├── api.ts                           # [MODIFY 可选] 增加上下文指标的可选类型字段，保持向后兼容。
└── components/ModelSettings.tsx     # [MODIFY 可选] 若需展示占用/策略开关，沿用现有表单样式最小改动。
```

## Key Code Structures

```ts
interface ContextControlConfig {
  enabled: boolean;
  tokensPerChar: number;
  toolOutputChars: number;
  toolOutputLines: number;
  workerHistoryChars: number;
  compactionThresholdRatio: number;
  onOverflow: "error" | "resume" | "retry_trimmed";
  sessionRotation: boolean;
}
```

```ts
interface ContextEstimate {
  estimatedTokens: number;
  contextWindow: number;
  ratio: number;
  inputTokens?: number;
  outputTokens?: number;
}
```

## Agent Extensions

### MCP

- **codegraph**
- Purpose: 在改动配置与提示注入前，用 `codegraph_explore` 定位 `ContextControlSchema`、`contextWindow`、`buildPromptBlock`、`prompt()` 的全部消费点与调用链。
- Expected outcome: 得到完整影响面清单，确认无遗漏的 config/settings/runtime 消费者，降低回归风险。

### SubAgent

- **code-explorer**
- Purpose: 实现完成后做最终只读扫描，核验所有进入模型上下文的入口（system prompt、用户 prompt、工具结果、记忆块）均已接入估算与限幅。
- Expected outcome: 输出覆盖清单与遗漏点报告，确认没有绕过控制器的上下文注入路径。