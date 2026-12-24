---
name: osa-tool-context-optimization
overview: 在 OpenSuperAgent 的 pizza/pi 两个运行时统一注入"工具结果截断 + 重复调用去重 + 失败反馈增强"治理层，压缩探索类工具（read/grep/shell）造成的上下文膨胀，减少冗余工具调用轮次，并新增 context_limits 配置项。
todos:
  - id: tool-result-governor
    content: 新建 tool-result-governor.ts，实现截断、Run 内重复调用去重缓存与失败反馈格式化
    status: completed
  - id: wire-facades
    content: 在 pi-agent.ts 与 pizza-agent.ts 的 guardTool 结果出口接入治理层
    status: completed
    dependencies:
      - tool-result-governor
  - id: config-schema
    content: 扩展 config.ts ContextLimitsSchema 新增 toolResult 配置段并更新 config.example.yaml
    status: completed
    dependencies:
      - tool-result-governor
  - id: worker-prompt
    content: 在 worker/loop.ts buildWorkerPrompt 增加先计划再调用与避免重复读取的指引
    status: completed
    dependencies:
      - tool-result-governor
  - id: tests-build
    content: 编写治理模块单元测试并执行构建验证
    status: completed
    dependencies:
      - wire-facades
      - config-schema
      - worker-prompt
---

## 需求概述

针对 OpenSuperAgent 任务运行中"模型等待过长 + 工具调用冗余"的性能瓶颈（单次运行 read 40 次、powershell 6 次、toolErrors 3 次，多段模型等待超 200s），将两项已确认的优化落地到代码库：

## 核心功能

### 1. 压缩探索上下文

- 工具结果（read/shell/grep 类）回传模型前做长度截断：超出上限采用"头部+尾部"保留策略，并附加截断提示（告知模型总长度与如何用 offset/limit 精准重读）
- read 类工具单次读取量受字符级上限约束，避免整文件涌入上下文
- 截断阈值可配置，默认关闭式兼容（超长才生效）

### 2. 工具调用去冗余

- 同一 Run 内对"完全相同工具名+参数"的重复调用做识别：命中缓存时不再执行，返回带"重复调用"警示的缓存结果或引导提示，减少无意义轮次
- 缓存按 Run 隔离，容量上限可配置
- 工具失败结果回传时格式化为结构化反馈（错误类型 + 可行动建议），降低模型盲目重试概率

## 预期效果

- 探索类工具结果不再无上限膨胀上下文，缩短模型每轮推理时间
- 重复 read/powershell 调用被拦截，减少工具轮次与上下文体积
- 失败反馈更可行动，减少因错误重试造成的轮次放大

## 技术方案

### 技术栈

- 复用现有栈：TypeScript + Node.js（backend/src），两套运行时 facade（pi-agent / pizza-agent）
- 不引入新依赖；治理逻辑纯函数实现，便于单测

### 实现思路

1. **新增工具结果治理模块**（单例无状态 + 每 Run 缓存）：

- `truncateToolResult(toolName, args, result, limits)`：对 read/shell/mcp 文本结果做头尾保留截断（如保留前 60% + 后 20%，上限可配），附加 `[truncated]` 提示含原始长度与重读建议
- `dedupeToolCall(runId, toolName, args)`：以 Run 为作用域的 LRU 缓存（键 = 工具名 + 规范化参数 JSON），命中直接返回带警示的缓存结果；容量上限可配
- `formatToolFeedback(toolName, error)`：结构化失败反馈（错误摘要 + 建议动作），替换原样回传

2. **接入点选择**：两个 facade 的 guardTool 出口（`pi-agent.ts` L285-315 / `pizza-agent.ts` L364-409），在工具执行后、结果组装 `content:[{type:"text"}]` 前统一过治理层——单点拦截覆盖所有工具，无需改外部 SDK（@tomsun28/pizza / @earendil-works/pi-coding-agent）内部历史
3. **配置扩展**：`config.ts` ContextLimitsSchema 增加 `toolResult` 子段（maxResultChars、dedupeEnabled、dedupeCacheSize），同步 `config.example.yaml` 注释；缺省值保证向后兼容
4. **提示词增强**：`worker/loop.ts` buildWorkerPrompt（L445-469）追加简短指引："调用前先列计划；优先 grep 定位再精读；避免重复读取同一文件"

### 性能与可靠性

- 截断为 O(n) 单遍字符串操作，缓存查找 O(1)，无热路径开销
- 事件日志层（summarize 160 字符）不受影响；_submit_result 结果不截断，保证交付完整性
- 治理层失败时降级为原样返回，不阻断工具链路

### 架构（Mermaid）

```mermaid
flowchart LR
    A[模型工具调用] --> B[facade guardTool<br/>pi-agent / pizza-agent]
    B --> C[工具执行<br/>AgentOS VM / controlTools / mcpTools]
    C --> D[ToolResultGovernor<br/>截断 + 去重缓存 + 失败反馈]
    D --> E[content 回传模型]
    F[context_limits.toolResult 配置] --> D
```

### 目录结构

```
backend/
├── src/
│   ├── llm/
│   │   └── tool-result-governor.ts   # [NEW] 截断/去重/失败反馈纯函数模块
│   ├── session/
│   │   ├── pi-agent.ts               # [MODIFY] guardTool 出口接入治理层
│   │   └── pizza-agent.ts            # [MODIFY] guardTool 出口接入治理层
│   ├── config.ts                     # [MODIFY] ContextLimitsSchema 扩展 toolResult 段
│   └── worker/
│       └── loop.ts                   # [MODIFY] buildWorkerPrompt 增加探索指引
├── config.example.yaml               # [MODIFY] context_limits 注释更新
└── src/__tests__/ (或现有测试目录)
    └── tool-result-governor.test.ts  # [NEW] 治理模块单元测试
```

### 关键接口（示意）

```ts
interface ToolResultLimits {
  maxResultChars: number;      // 默认 12000
  headRatio: number;           // 头部保留比例
  tailRatio: number;           // 尾部保留比例
  dedupeEnabled: boolean;      // 默认 true
  dedupeCacheSize: number;     // 每 Run 缓存条数，默认 32
}
function governToolResult(ctx: RunCtx, toolName: string, args: unknown,
  result: ToolResultContent, limits: ToolResultLimits): ToolResultContent;
```