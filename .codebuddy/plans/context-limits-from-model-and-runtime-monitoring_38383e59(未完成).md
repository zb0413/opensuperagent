---
name: context-limits-from-model-and-runtime-monitoring
overview: 改为从模型发现 API 自动获取 contextWindow/maxTokens 上下限，并在 agent 运行时监控上下文占用比例（估算+真实用量），持久化到运行记录与事件流；本轮仅列计划不写代码。
todos:
  - id: extend-model-discovery
    content: Use [mcp:codegraph] 扩展 LlmClient.models() 解析模型上下限字段
    status: pending
  - id: build-model-catalog
    content: 新建 model-catalog 实现探测缓存与回退链
    status: pending
    dependencies:
      - extend-model-discovery
  - id: wire-model-limits
    content: 改造两处 resolveModel 优先使用探测到的上下限
    status: pending
    dependencies:
      - build-model-catalog
  - id: build-usage-monitor
    content: 新建 context 模块实现占用比例估算与采样
    status: pending
  - id: persist-usage
    content: 运行时采样用量并填充 Run 字段发事件
    status: pending
    dependencies:
      - build-model-catalog
      - build-usage-monitor
  - id: expose-and-docs
    content: API 可选暴露指标并补齐配置与文档
    status: pending
    dependencies:
      - persist-usage
  - id: verify-coverage
    content: Use [subagent:code-explorer] 校验覆盖并补测试
    status: pending
    dependencies:
      - expose-and-docs
---

## 用户诉求

- 弄清 OpenSuperAgent 当前上下文管理由谁控制、控制到什么程度
- 上下文上下限（contextWindow/maxTokens）改为从模型发现 API 自动获取，手工配置作为覆盖/兜底
- agent 运行时监控上下文占用比例，结果可观测（运行记录、事件流、可选前端）
- 先列计划，不写代码，确认后再实施

## 产品概述

在不改变代理运行流程的前提下，为系统补上"模型能力自动探测 + 运行时占用监控"两层能力：启动时从模型 API 拉取真实上下限，运行时持续计算已用上下文占上限的比例并持久化到运行记录与事件流。默认保持向后兼容，探测失败时回退到手工配置或保守默认值。

## 核心功能

- 模型能力探测：解析 GET /models 响应中的上下限字段，统一不同 provider 的字段差异
- 回退链与缓存：探测值优先、手工配置次之、保守默认兜底；带 TTL 缓存避免重复探测
- 占用比例估算：agent 运行时按可配置字符/token 比计算已用上下文占上限的比例
- 用量持久化与暴露：填充 Run.inputTokens/outputTokens，发出指标事件，API 按需暴露

## Tech Stack Selection

- 沿用现有后端技术栈：Node.js + TypeScript
- 配置校验：Zod（backend/src/settings/store.ts）
- 数据模型：Prisma（backend/prisma/sqlite/schema.prisma）
- 测试：现有 backend/test/*.test.ts

## Implementation Approach

策略：把"模型能力获取"与"占用监控"拆成两条独立链路，分别落在 OSA 可控边界（模型发现客户端、resolveModel 注册点、运行时事件采样）内。

高层流程：

1. 代理初始化时，通过扩展后的模型发现客户端拉取 /models 元数据，解析出 contextWindow/maxTokens，缓存并注入 resolveModel。
2. 运行时在关键节点（提示组装、模型调用前后）采样上下文占用，估算已用 token 与上限占比。
3. 把用量写入 Run 记录并通过事件流发出，API 按需暴露给前端。

关键决策与取舍：

- 探测值优先、配置兜底：/models 字段不统一且常缺失，必须定义字段优先级与回退链（探测 > 手工配置 > 保守默认），保证探测失败不影响运行。
- 估算为主、真实为辅：SDK 未暴露受支持的 usage API，采用可配置字符/token 比估算；真实 usage 仅在 SDK 事件可用时 opportunistic 捕获，不依赖其做正确性判断。
- 缓存探测结果：模型能力不常变，用 TTL 缓存避免每次 Run 重复请求 /models，降低延迟与配额消耗。
- YAGNI：本轮不做压缩/限幅/降级/会话轮换，聚焦获取与监控。

## Implementation Notes

- 复用 LlmClient.models()（client.ts:92-99）扩展返回结构，不另起 HTTP 客户端；保留 test() 连通性探测原样。
- 改造两处 resolveModel（pizza-agent.ts:193-228 / pi-agent.ts:184-218）：把 `cfg.contextWindow ?? 128000` / `cfg.maxTokens ?? 8192` 改为优先取探测值。
- 日志沿用 redact()/logValue()/sanitizeMemoryTool*，禁止记录完整 prompt 或密钥；指标事件走 deps.events.emit()。
- 向后兼容：新增配置全部带默认值；探测默认开启但失败静默回退；不修改 Prisma schema（Run 字段已存在），不改既有 API 契约。
- 性能：占用估算只遍历已拼好的字符串一次，O(n)；探测结果缓存避免 N 次重复请求。
- 爆炸半径：不修改 SDK 内部；不改对话历史结构；前端仅做向后兼容的可选字段扩展。

## Architecture Design

- 新增 backend/src/llm/model-catalog.ts：模型能力探测、字段解析、缓存与回退链，作为"从模型获取上下限"的单一入口。
- 新增 backend/src/context/：占用估算器（字符/token 比）与运行时用量采样器。
- 数据流：模型发现 API → model-catalog 解析缓存 → resolveModel 注册 → 运行时采样占用 → Run 记录 + 事件流 → API/前端。

```mermaid
flowchart TD
  A[代理初始化] --> B[model-catalog 探测 GET /models]
  B --> C{解析到上下限?}
  C -- 是 --> D[缓存探测值]
  C -- 否 --> E[回退手工配置/保守默认]
  D --> F[resolveModel 注册模型能力]
  E --> F
  F --> G[运行时采样上下文占用]
  G --> H[估算已用 token 与占比]
  H --> I[填充 Run 用量字段 + 发事件]
  I --> J[API/前端可选展示]
```

## Directory Structure

backend/
├── src/
│   ├── llm/
│   │   ├── client.ts # [MODIFY] 扩展 models() 返回模型能力元数据（上下限字段解析），保留 test() 原样
│   │   └── model-catalog.ts # [NEW] 探测/缓存/解析 contextWindow、maxTokens，暴露字段优先级与回退链
│   ├── context/
│   │   ├── types.ts # [NEW] 占用估算与用量采样相关类型定义
│   │   └── usage-monitor.ts # [NEW] 字符/token 比估算、占用比例计算、运行时采样器
│   ├── session/
│   │   ├── pizza-agent.ts # [MODIFY] resolveModel 接入探测值；运行时采样用量并捕获 SDK usage
│   │   └── pi-agent.ts # [MODIFY] 同 pizza-agent 的接入
│   ├── storage/repos/
│   │   └── sessions.ts # [MODIFY] 新增 recordTokenUsage() 填充 Run.inputTokens/outputTokens
│   ├── settings/store.ts # [MODIFY] 新增探测开关/缓存TTL/比例系数配置，带默认值
│   ├── config.ts # [MODIFY] 新增 context_limits 配置解析
│   └── api/
│       ├── server.ts # [MODIFY 可选] 运行/事件响应暴露占用估算与真实用量
│       └── console-view.ts # [MODIFY 可选] read model 增加用量字段
├── config.yaml # [MODIFY] 增加带注释的 context_limits 默认配置块
├── test/
│   ├── model-catalog.test.ts # [NEW] 覆盖字段解析、回退链、缓存、不同 provider 字段差异
│   ├── context-usage.test.ts # [NEW] 覆盖占用比例估算与采样
│   ├── settings.test.ts # [MODIFY] 校验新配置默认值与边界
│   ├── config.test.ts # [MODIFY] 校验 context_limits 解析
│   └── self-check.test.ts # [MODIFY] 覆盖探测失败回退路径
└── README.md # [MODIFY] 补文档：上下限从模型获取说明 + 监控配置项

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

## Agent Extensions

### MCP

- **codegraph**
- Purpose: 实现前用 codegraph_explore 梳理 model-catalog 与 usage-monitor 的影响面，定位 resolveModel、LlmClient.models()、Run 用量字段的全部消费点
- Expected outcome: 得到完整影响面清单，确认无遗漏的模型能力消费者与用量写入点

### SubAgent

- **code-explorer**
- Purpose: 实现完成后做只读扫描，核验所有模型注册点都接入了探测值、所有用量写入路径都已覆盖
- Expected outcome: 输出覆盖清单与遗漏点报告，确认没有绕过探测/监控的路径