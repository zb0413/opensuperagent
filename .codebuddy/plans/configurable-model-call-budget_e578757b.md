---
name: configurable-model-call-budget
overview: 将 Pizza/Pi 引擎中硬编码的 Router 16 次、Worker 40 次每轮模型调用上限改为可在 backend/config.yaml 配置，默认保持现有数值；不实现随机等待。
todos:
  - id: inspect-and-schema
    content: 使用 [subagent:code-explorer] 复核上限引用，扩展 ConfigSchema
    status: completed
  - id: wire-factory
    content: 通过 AgentFactoryDeps 注入上限解析函数
    status: completed
    dependencies:
      - inspect-and-schema
  - id: replace-constants
    content: 替换 Pizza/Pi 引擎硬编码上限
    status: completed
    dependencies:
      - wire-factory
  - id: update-config-files
    content: 更新 config.yaml、示例与双语 README
    status: completed
    dependencies:
      - inspect-and-schema
  - id: add-tests
    content: 补充默认值、非法值与引擎预算测试
    status: completed
    dependencies:
      - replace-constants
      - update-config-files
  - id: run-tests
    content: 运行配置与 Pizza/Pi 测试验证默认行为
    status: completed
    dependencies:
      - add-tests
---

## 产品概述

将 OpenSuperAgent 后端内部“每次 Run 模型调用次数上限”从硬编码改为配置文件可调。用户最初提到随机等待，但已确认该报错不是服务商限流，而是项目自身的调用预算保护；本次不实现随机等待、退避或 429 重试。

## 核心需求

- 在 `backend/config.yaml`（用户称 config.yml）中新增可配置上限：Router/Watchdog 默认 16，Worker 默认 40。
- 不配置时保持现有默认值与错误行为，错误文案仍为 `Model call budget exceeded (N)`，其中 N 为实际配置值。
- 配置仅控制内部防循环预算，不改变模型请求频率、不增加等待时间。
- 新值必须为正整数，避免把保护上限意外关闭。
- 同步更新配置示例与说明文档，明确这是内部预算而非 API 限流。

## 技术栈选择

沿用现有后端技术栈：Node.js + TypeScript、Zod 配置校验、`yaml` 解析、`node:test` 单元测试；不新增依赖，不改动前端。

## 实现方案

### 总体策略

在 `ConfigSchema` 的 `router` / `worker` 段新增 `max_calls`，启动时解析一次；通过既有 `AgentFactoryDeps` 注入一个按 owner 解析上限的函数，Pizza 与 Pi 两个引擎用该函数替换本地常量。Watchdog 继续沿用 Router 的上限，以保持当前语义。

### 关键决策

- **两个键而非三个**：只暴露 `router.max_calls` 与 `worker.max_calls`；Watchdog 属于 agent 类会话，映射为 Router 上限，避免增加无实际差异的配置面。
- **默认值集中定义**：在 `config.ts` 导出 `DEFAULT_ROUTER_MAX_CALLS = 16` / `DEFAULT_WORKER_MAX_CALLS = 40`，供 Zod 默认值与引擎兜底共用，避免重复硬编码。
- **依赖可选注入**：`AgentFactoryDeps.maxCalls` 设为可选，引擎保留默认常量兜底，降低对直接调用工厂函数的兼容风险。
- **不做频率控制**：不引入 sleep、jitter、429 retry；该报错来自内部计数，随机等待无法解决，且会给每次调用增加延迟。
- **复杂度与性能**：每次模型调用仅一次 O(1) 数值读取；配置在 `App.create` 时解析，无额外 I/O、无热重载成本。

## 执行要点

- 复用现有 `roleModelParams(config)` 的风格，在其附近新增 `agentMaxCalls(config, owner)`；不要改动 `modelSeedFromConfig`。
- 引擎中原常量位于 `pizza-agent.ts:60-61` 与 `pi-agent.ts:46-47`，上限判定在 `LLM_CALL_REQUESTED` / `turn_start` 与工具执行后分支；只替换上限来源，保留计数、重置与中止逻辑。
- 保持错误文案与中止流程不变，仅把 `maxCalls` 改为解析后的值。
- `config.ts:270-274` 已对 `router` / `watchdog` / `worker` 做字符串环境变量展开；`max_calls` 是数字字段，文档应写字面量整数，不要承诺 `${ENV_VAR}` 支持（会变成字符串导致 Zod 数字校验失败）。本次不扩展环境变量预处理。
- 配置文件改动同时覆盖 `config.yaml` 与 `config.example.yaml`；测试 harness 从 `config.example.yaml` 加载配置，因此示例中的缺省值不会影响测试时长。
- 仅修改预算相关代码，避免触碰 `llm/client.ts`（它只做模型发现/连通性探测，不参与 Agent 调用）。

## 目录结构

```
d:/my_git/opensuperagent/
├── backend/
│   ├── src/
│   │   ├── config.ts              # [MODIFY] 导出默认上限常量；在 router/worker schema 增加 max_calls（正整数）；新增 agentMaxCalls(config, owner) 辅助函数。
│   │   ├── app.ts                 # [MODIFY] 构造 AgentFactoryDeps 时传入 maxCalls: (owner) => agentMaxCalls(config, owner)。
│   │   ├── session/
│   │   │   ├── factory.ts         # [MODIFY] AgentFactoryDeps 增加可选 maxCalls 解析函数，说明 watchdog 复用 router 上限。
│   │   │   ├── pizza-agent.ts     # [MODIFY] 删除本地 16/40 常量，改用 deps.maxCalls?.(owner) ?? 默认常量；保持计数与报错流程不变。
│   │   │   └── pi-agent.ts        # [MODIFY] 同 Pizza，替换硬编码上限来源并保留 turn_start / 工具后预算判定。
│   ├── config.yaml                # [MODIFY] 在 router 与 worker 段加入 max_calls: 16 / 40 及“内部预算，非限流”注释。
│   ├── config.example.yaml        # [MODIFY] 同步加入注释化示例，保证 init 模板与运行时配置一致。
│   └── test/
│       ├── config.test.ts         # [MODIFY] 断言缺省值、自定义值与 0/负数/小数被拒绝。
│       ├── pizza-runtime.test.ts  # [MODIFY] 新增配置上限生效测试，保留现有“预算耗尽后重置”用例。
│       ├── pi-runtime.test.ts     # [MODIFY] 新增 Pi 引擎读取配置上限的用例。
│       └── helpers/pi.ts          # [MODIFY] piHarness 增加可选 configure 回调，仿照 pizzaHarness 覆写 config 后创建 App。
├── README.md                      # [MODIFY] 中文说明新增配置项及其与 API 限流的区别。
└── README.en.md                   # [MODIFY] 英文说明同步更新。
```

## 关键代码结构

```ts
export const DEFAULT_ROUTER_MAX_CALLS: number;
export const DEFAULT_WORKER_MAX_CALLS: number;
export function agentMaxCalls(
  config: AppConfig,
  owner: "router" | "worker" | "watchdog",
): number;

export interface AgentFactoryDeps {
  // ...existing deps
  maxCalls?: (owner: "router" | "worker" | "watchdog") => number;
}
```

## Agent Extensions

### SubAgent

- **code-explorer**
- Purpose: 复核所有 `ROUTER_MAX_CALLS` / `WORKER_MAX_CALLS` 引用、工厂构造点与配置字段传播路径，确认没有遗漏的硬编码副本。
- Expected outcome: 输出需改动文件清单与行号，确认仅上述文件受影响，且没有额外的上限常量或工厂调用点。