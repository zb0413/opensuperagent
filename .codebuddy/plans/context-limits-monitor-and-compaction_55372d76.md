---
name: context-limits-monitor-and-compaction
overview: 整合三项能力：从模型 API 自动获取上下文上下限（手工配置兜底）、运行时监控占用比例、达到阈值时触发上下文压缩（压缩卡+持久化，会话轮换灰度）。本轮仅列计划不写代码。
todos:
  - id: extend-model-discovery-and-catalog
    content: Use [mcp:codegraph] 梳理影响面并扩展模型发现与目录回退链
    status: completed
  - id: wire-model-limits
    content: 改造两处 resolveModel 优先使用探测到的上下限
    status: completed
    dependencies:
      - extend-model-discovery-and-catalog
  - id: build-usage-monitor
    content: 新建 context 模块实现占用比例估算与采样
    status: completed
  - id: build-compactor
    content: 实现阈值压缩卡生成持久化与 system prompt 注入
    status: completed
    dependencies:
      - wire-model-limits
      - build-usage-monitor
  - id: persist-usage-and-events
    content: 采样用量填充 Run 字段并发指标与压缩事件
    status: completed
    dependencies:
      - wire-model-limits
      - build-usage-monitor
      - build-compactor
  - id: expose-and-docs
    content: API 暴露指标并补齐配置与文档
    status: completed
    dependencies:
      - persist-usage-and-events
  - id: verify-coverage
    content: Use [subagent:code-explorer] 校验覆盖并补测试
    status: completed
    dependencies:
      - expose-and-docs
---

## User Requirements

- 弄清 OpenSuperAgent 当前上下文管理由谁控制、控制到什么程度。
- 上下文上下限（contextWindow/maxTokens）改为从模型发现 API 自动获取，手工配置作为覆盖与兜底。
- agent 运行时监控上下文占用比例，结果可观测（运行记录 + 事件流 + 可选前端展示）。
- 当上下文占用达到可配置阈值时，自动触发上下文压缩，释放上下文压力并支持优雅续跑。
- 保持向后兼容；本轮只列计划不写代码，确认后再实施。

## Product Overview

在不改变代理运行流程的前提下，为系统补上"模型能力自动探测 + 运行时占用监控 + 阈值压缩"三层能力：启动时从模型 API 拉取真实上下限，运行时持续计算已用上下文占上限的比例，达到阈值时生成压缩状态卡并注入，触顶时按策略续跑而非直接失败。默认保守配置，探测或压缩失败时静默回退，不影响现有运行。

## Core Features

- 模型能力探测：解析 GET /models 响应中的上下限字段，统一不同 provider 的字段差异，带 TTL 缓存。
- 回退链与覆盖：探测值优先、手工配置次之、保守默认兜底；探测失败不影响运行。
- 占用比例估算：运行时按可配置字符/token 比计算已用上下文与上限占比， opportunistically 捕获真实用量。
- 阈值触发压缩：占用达到阈值时聚合决策/踩坑/待办/操作状态生成压缩卡，持久化并注入 system prompt，标记更早历史已被取代。
- 用量可观测：填充 Run.inputTokens/outputTokens，发出占用与压缩指标事件，API 按需暴露。
- 优雅续跑：触顶时按策略处理（报错 / 续跑 / 裁剪重试），复用现有产物保留机制。

## Tech Stack Selection

- 沿用现有后端技术栈：Node.js + TypeScript；配置校验用 Zod（`backend/src/settings/store.ts`）；数据模型用 Prisma（`backend/prisma/sqlite/schema.prisma`）；测试沿用 `backend/test/*.test.ts`。
- 不引入分词依赖：采用可配置字符/token 比做阈值估算，真实 usage 仅在 SDK 事件可用时捕获。
- 继续复用外部 SDK（Pizza / Pi）作为对话历史持有者，不改写其内部消息数组。

## Implementation Approach

策略：把能力拆成"探测 → 监控 → 压缩"三条链路，均落在 OSA 可控边界（模型发现客户端、resolveModel 注册点、运行时事件采样、动态 system prompt 注入）内。

高层流程：

1. Facade 工厂创建时（两处工厂均为 async）通过 model-catalog 探测 `/models`，解析上下限并缓存，注入同步的 `resolveModel`。
2. 每次 Run 组装提示前，usage-monitor 估算已用 token 与上限占比并采样用量。
3. 占比 >= 阈值时，compactor 生成压缩卡、持久化到 `AgentMemory`，并入动态 system prompt，经 `resourceLoader.reload()` / `before_agent_start` 生效。
4. 触顶（`stop_reason="length"`）时按 `onOverflow` 策略处理，复用 `preserveBudgetWork()` 保留工作区产物。

关键决策与取舍：

- **探测值优先、配置兜底**：`/models` 字段不统一且常缺失（OpenAI 兼容常见 `context_length`/`max_input_tokens`/`max_output_tokens`，Anthropic 常见 `max_input_tokens`），必须定义字段优先级与回退链（探测 > 手工配置 > 保守默认），探测失败静默回退。
- **在 async 工厂边界探测**：`resolveModel` 是同步函数，直接改异步会波及调用链；改为在 `createPizzaFacadeFactory` / `createPiFacadeFactory` 的 async 初始化阶段预解析上下限并闭包注入，改动最小。
- **软压缩而非改写 SDK 历史**：无证据表明 SDK 暴露受支持的 compaction API；用"压缩卡 + 记忆持久化 + 续跑"等价实现，SDK 原始历史不立即缩小，真正释放由会话轮换（feature flag，默认关闭）承担。
- **估算为主、真实为辅**：SDK 未暴露受支持 usage API，估算只遍历已拼好的字符串一次（O(n)），真实用量 opportunistic 捕获，不作正确性依据。
- **YAGNI**：不做 token 计费、不做多会话全局压缩、不改前端视觉体系。

```mermaid
flowchart TD
  A[Facade 工厂 async 初始化] --> B[model-catalog 探测 GET /models]
  B --> C{解析到上下限?}
  C -- 是 --> D[缓存探测值]
  C -- 否 --> E[回退手工配置/保守默认]
  D --> F[resolveModel 注册模型能力]
  E --> F
  F --> G[Run 组装提示: usage-monitor 估算占比]
  G --> H{占比 >= 压缩阈值?}
  H -- 否 --> L[调用 SDK facade.prompt]
  H -- 是 --> I[compactor 生成压缩卡]
  I --> J[持久化 AgentMemory + 注入 system prompt]
  J --> L
  L --> M{stop_reason length 或溢出?}
  M -- 是 --> N[onOverflow: 续跑/裁剪重试]
  M -- 否 --> O[写入 Run 用量 + 发指标/压缩事件]
  O --> P[API/前端可选展示]
```

## Implementation Notes

- **复用既有模式**：动态 system prompt 继续走 `dynamicSystemPrompt + systemPromptOverride + facade.resourceLoader.reload()`（Pizza `pizza-agent.ts:385-397,574-581`）与 `before_agent_start` 钩子（Pi `pi-agent.ts:289-295,555-560`）；续跑复用 `worker/loop.ts:228-260` 的 `preserveBudgetWork()`；压缩卡聚合复用 `memory/service.ts:248-315`、`rankDecisions/rankPitfalls`。
- **接入点精确**：Pizza 用量/历史可从 `eventStore.query()`（`pizza-agent.ts:594`）与 `LLM_CALL_REQUESTED` 事件（460-465）取；Pi 从 `agentSession.state.messages`（576）与 `turn_start`（476-481）取；两处 `prompt()` 为 async，可安全插入异步探测/压缩。
- **日志与脱敏**：指标事件沿用 `deps.events.emit()`，文本沿用 `redact()` / `logValue()` / `sanitizeMemoryTool*()` / `summarize()` 限长；禁止记录完整 prompt 或密钥。
- **向后兼容**：新增配置全部带默认值；探测/压缩默认开启但失败静默回退；`onOverflow` 默认 `error` 保持现状；不改 Prisma schema（Run 字段已存在），不改既有 API 契约。
- **性能**：探测结果 TTL 缓存避免每次 Run 重复请求 `/models`；估算 O(n) 且 n 为 prompt 长度；压缩卡注入受既有字符预算约束，避免放大上下文。
- **爆炸半径**：不修改 SDK 内部、不改对话历史结构；前端仅做向后兼容的可选字段扩展。

## Architecture Design

- 新增 `backend/src/llm/model-catalog.ts` 作为"从模型获取上下限"单一入口（探测、字段解析、缓存、回退链）。
- 新增 `backend/src/context/`（`types.ts`、`usage-monitor.ts`、`compactor.ts`）承载占用估算、运行时采样与阈值压缩。
- 数据流：模型发现 API → model-catalog → resolveModel 注册 → 运行时采样占比 → 阈值触发 compactor → Run 记录 + 事件流 → API/前端。
- 模块关系：配置来自 `settings/store.ts` + `config.ts`；压缩卡持久化复用 `AgentMemory` 仓储；用量写入复用 `storage/repos/sessions.ts`。

## Directory Structure

```
backend/
├── src/
│   ├── llm/
│   │   ├── client.ts              # [MODIFY] 扩展 models() 返回模型能力元数据（上下限字段解析），保留 test() 原样
│   │   └── model-catalog.ts       # [NEW] 探测/缓存/字段优先级/回退链，暴露 resolveLimits()
│   ├── context/
│   │   ├── types.ts               # [NEW] ModelLimits/ContextUsage/CompactionCard/ContextLimitsConfig 类型
│   │   ├── usage-monitor.ts       # [NEW] 字符/token 比估算、占比计算、运行时采样器
│   │   └── compactor.ts           # [NEW] 压缩卡生成、AgentMemory 持久化、system prompt 注入文本
│   ├── session/
│   │   ├── pizza-agent.ts         # [MODIFY] async 工厂探测注入 resolveModel；prompt() 采样/压缩；捕获用量与 length 溢出
│   │   └── pi-agent.ts            # [MODIFY] 同 pizza-agent 的探测/采样/压缩/溢出接入
│   ├── worker/
│   │   └── loop.ts                # [MODIFY] 历史裁剪接入预算；压缩后续跑复用 preserveBudgetWork()
│   ├── storage/repos/
│   │   └── sessions.ts            # [MODIFY] 新增 recordTokenUsage() 填充 Run.inputTokens/outputTokens
│   ├── settings/store.ts          # [MODIFY] 新增探测开关/缓存TTL/比例系数/压缩阈值与策略配置，带默认值
│   ├── config.ts                  # [MODIFY] 新增 context_limits 配置解析
│   └── api/
│       ├── server.ts              # [MODIFY 可选] 运行/事件响应暴露占用估算、真实用量与压缩事件
│       └── console-view.ts        # [MODIFY 可选] read model 增加用量字段
├── config.yaml                    # [MODIFY] 增加带注释的 context_limits 默认配置块
├── test/
│   ├── model-catalog.test.ts      # [NEW] 字段解析、回退链、缓存、不同 provider 字段差异
│   ├── context-usage.test.ts      # [NEW] 占用比例估算与采样
│   ├── context-compaction.test.ts # [NEW] 阈值触发、压缩卡生成/持久化/注入、溢出策略
│   ├── settings.test.ts           # [MODIFY] 校验新配置默认值与边界
│   ├── config.test.ts             # [MODIFY] 校验 context_limits 解析
│   └── self-check.test.ts         # [MODIFY] 覆盖探测失败回退路径
└── README.md                      # [MODIFY] 上下限从模型获取 + 占用监控 + 阈值压缩的配置与运维说明
```

## Key Code Structures

```ts
interface ModelLimits {
  contextWindow: number;
  maxTokens: number;
  source: "probe" | "config" | "default";
}
```

```ts
interface ContextUsage {
  estimatedTokens: number;
  contextWindow: number;
  ratio: number;
  inputTokens?: number;
  outputTokens?: number;
}
```

```ts
interface ContextLimitsConfig {
  probeEnabled: boolean;
  probeCacheTtlMs: number;
  tokensPerChar: number;
  compactionThresholdRatio: number;
  onOverflow: "error" | "resume" | "retry_trimmed";
  sessionRotation: boolean;
}
```

## Agent Extensions

### MCP

- **codegraph**
- Purpose: 实现前用 `codegraph_explore` 梳理 model-catalog、usage-monitor、compactor 的影响面，定位两处 `resolveModel`、`LlmClient.models()`、动态 system prompt 注入点与 `Run` 用量字段的全部消费者。
- Expected outcome: 得到完整影响面清单，确认无遗漏的模型能力消费者、用量写入点与压缩注入点。

### SubAgent

- **code-explorer**
- Purpose: 实现完成后做只读扫描，核验所有模型注册点接入探测值、所有上下文注入路径（system prompt / 用户 prompt / 工具结果 / 记忆块）均纳入估算与压缩，且用量写入路径全覆盖。
- Expected outcome: 输出覆盖清单与遗漏点报告，确认没有绕过探测/监控/压缩的路径。