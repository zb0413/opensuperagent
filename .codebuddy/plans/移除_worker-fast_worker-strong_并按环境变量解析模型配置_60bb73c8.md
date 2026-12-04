---
name: 移除 worker-fast/worker-strong 并按环境变量解析模型配置
overview: 去掉 /#system 路由页的 worker profile 选择器，让 worker 卡片/详情与后端运行时直接使用 definitions 中经环境变量解析后的真实模型与 provider，并在启动时（含 serve）重新解析 seed definitions 与 config。
todos:
  - id: backend-direct-model
    content: 用 [mcp:codegraph] 核对调用点，新增 resolveDefinition 直连定义模型
    status: completed
  - id: worker-session-wiring
    content: worker session 透传 definition，pizza/pi 改用直连模型
    status: completed
    dependencies:
      - backend-direct-model
  - id: serve-env-refresh
    content: serve 启动时重新导入 seed definitions 并按环境变量解析
    status: completed
    dependencies:
      - backend-direct-model
  - id: system-profiles-removal
    content: 移除系统页 Routing 中的 worker profile 选择器
    status: completed
  - id: frontend-resolved-values
    content: overview 暴露解析后模型，卡片与详情展示真实值
    status: completed
    dependencies:
      - backend-direct-model
  - id: tests-and-scripts
    content: 用 [subagent:code-explorer] 更新受影响测试与验证脚本
    status: completed
    dependencies:
      - worker-session-wiring
      - serve-env-refresh
      - frontend-resolved-values
      - system-profiles-removal
---

## User Requirements

- `/#system` 页面不再显示按 worker 定义生成的 `worker-fast` / `worker-strong` 模型 profile 配置行；Router、Default Worker、Watchdog 三项保留。
- `#workers` 列表卡片与点击 worker 后的详情面板中，Model / Provider 显示为实际可用的模型与提供方，不再显示 `worker-fast` / `worker-strong`。
- worker 执行时直接使用定义中经环境变量解析出的模型与 provider，不再通过 profile key 解析路由。
- `backend/seed/definitions/*.yaml` 与 `backend/config.yaml` 中的 `model` / `provider` 按环境变量解析，且 `serve` 启动时也要重新解析，不仅限于 `init`。

## Product Overview

worker 模型配置统一由 definitions 与环境变量驱动，控制台只呈现真实可用的模型信息，不再暴露内部 profile 名称。

## Core Features

- 系统页路由表单精简为三类角色配置，移除 worker profile 行。
- worker 卡片与详情统一展示解析后的真实模型和 provider。
- 后端 worker 按定义直连模型路由，并对旧 profile 数据保留兼容回退。
- 启动时按环境变量解析定义与全局配置，`serve` 也会刷新 seed definitions。

## Tech Stack Selection

- 后端：Node.js + TypeScript（Express 风格 API server）、SQLite/Prisma 存储、YAML 配置，复用现有 `expandEnvReferences` 环境变量解析工具。
- 前端：React + TypeScript + Vite，现有 CSS 与 `@phosphor-icons/react`。
- 测试：Node 内置 test runner（`.test.ts`），沿用现有 harness。

## Implementation Approach

保留 `routing.profiles` 数据结构与 `SettingsStore.resolve()` 以避免破坏已有数据库和外部脚本，但解除 worker 运行时对 profile key 的依赖。新增 `SettingsStore.resolveDefinition()` 从环境变量展开后的定义中直接解析 provider 与模型；将完整 definition 透传到 session facade；在 `/api/overview` 中附加解析后的展示字段；系统页移除 profile 行；`serve` 启动时复用 `importSeed` 重新导入定义。

关键决策与权衡：

1. 不删除 `routing.profiles` / `seedDefinitionModels`，仅停止在启动时调用。旧库或环境变量未设置时若命中 legacy profile，则回退旧解析路径，保证向后兼容；代价是库中可能残留不可见 profile，但不影响功能。
2. `FacadeFactory` 输入新增可选 `definition`，pizza 与 pi 通过共享的 `AgentFactoryDeps` 注入同一个 `resolveWorkerDefinition`，避免两套运行时分别改逻辑。
3. overview 新增 `resolvedModel` / `resolvedProvider` 而非覆盖原始 `model` / `provider`，前端用 fallback 展示，兼容尚未刷新定义的旧数据。
4. `serve` 重新导入直接复用 `cmdInit` 的 `importSeed` 链路，不新增解析器；`expandEnvReferences` 已对 `${NAME:- fallback}` 的 fallback 做 trim，无需改动。

性能：定义数量约 11 个，`resolveDefinition` 在 session 创建时按 provider 数量做一次线性查找，并在每次 Run 复用已解析配置；overview 映射为 O(n)，无 N+1 或额外 I/O。

## Implementation Notes

- `backend/config.yaml` 使用无 fallback 的 `${DEFAULT_MODEL}` / `${DEFAULT_PROVIDER}`，未设置时 `loadConfig` 会抛错，因此正常启动必然拿到真实模型；seed YAML 的 `worker-fast` 仅作为未设置时的兜底。
- `importSeed` 通过 `upsertDefinition(spec, true)` 写入，需沿用 `cmdInit` 相同语义，避免覆盖控制台编辑；`serve` 重导入仅在 `cmdServe` 中增加一次 Store 打开，随后关闭再交给 `App.create`。
- 移除 `App.create` 中的 `seedDefinitionModels` 调用，但保留方法签名供现有测试与迁移使用；`resolveDefinition` 命中 `routing.profiles[def.model]` 时回退 `resolve("worker", def.model)`，防止 `worker-tools-runtime.test.ts` 等既有用例回归。
- 日志沿用 `app.events.emit({ scope: "system", kind: "settings" })` 模式，重导入只输出 definition id 摘要，避免刷屏；不要把 apiKey 暴露到 overview，前端仅接收模型与 provider 名称。

## Architecture Design

```mermaid
flowchart LR
  A[config.yaml + seed definitions YAML] --> B[expandEnvReferences]
  B --> C[cmdInit / cmdServe importSeed]
  C --> D[(catalog 定义库)]
  D --> E[SettingsStore.resolveDefinition]
  E --> F[worker session pizza/pi]
  E --> G[/api/overview 附加 resolved 字段]
  G --> H[workers 卡片 + DetailPanel]
  I[SystemPage RoutingEditor] --> J[仅 Router / Worker / Watchdog]
```

## Directory Structure Summary

`seed/definitions/*.yaml` 与 `backend/config.yaml` 已使用 `${DEFAULT_MODEL:- ...}` / `${DEFAULT_PROVIDER}` 且现有解析器已支持展开，无需编辑；以下为需要修改或新增的文件。

```
d:/my_git/opensuperagent/
├── backend/
│   ├── src/
│   │   ├── cli.ts                        # [MODIFY] cmdServe 启动时打开 Store 调用 importSeed 重导入 seed definitions，并在 App.create 前关闭，复用 env 展开
│   │   ├── app.ts                        # [MODIFY] 移除 App.create 中 seedDefinitionModels 调用；向 AgentFactoryDeps 注入 resolveWorkerDefinition，指向 settings.resolveDefinition
│   │   ├── settings/store.ts             # [MODIFY] 新增 resolveDefinition(def)：按 def.provider 找 provider、def.model 作真实模型，合并 definitionModelParams；命中 legacy profile 时回退 resolve("worker", def.model)
│   │   ├── session/factory.ts            # [MODIFY] AgentFactoryDeps 新增可选 resolveWorkerDefinition，供 pizza/pi 共享注入
│   │   ├── session/manager.ts            # [MODIFY] FacadeFactory 输入新增 definition?: WorkerDefinitionSpec，用于透传完整定义
│   │   ├── session/pizza-agent.ts        # [MODIFY] owner 为 worker 且 definition 存在时优先调用 resolveWorkerDefinition，否则保留 resolveModel 回退
│   │   ├── session/pi-agent.ts           # [MODIFY] 同 pizza-agent 的解析分支，保持两种 agent 行为一致
│   │   ├── worker/loop.ts                # [MODIFY] sessions.open 时传入 definition: task.definition
│   │   ├── api/console-view.ts           # [MODIFY] overview 的 definitions 附加 resolvedModel / resolvedProvider，失败时回退原始值
│   │   ├── api/self-check.ts             # [MODIFY] worker 探测改用 settings.resolveDefinition(definition)，移除对 routing.profiles[definition.model] 的依赖
│   │   └── types.ts                      # [MODIFY] 更新 WorkerDefinitionSpec.model / provider 注释，明确为真实模型与提供方
│   └── test/
│       ├── settings.test.ts              # [MODIFY] 补充 resolveDefinition 直连与 legacy profile 回退用例
│       ├── definition-model.test.ts      # [NEW] 端到端覆盖：env 导入 YAML、overview 解析字段、worker 直连模型
│       └── worker-tools-runtime.test.ts  # [MODIFY] 确认 legacy profile 回退用例通过，必要时更新断言
└── frontend/
    └── src/
        ├── api.ts                        # [MODIFY] WorkerDefinition 增加可选 resolvedModel / resolvedProvider 字段
        ├── pages/SystemPage.tsx          # [MODIFY] 不再向 SelfCheckPanel 传 profiles
        ├── components/SelfCheckPanel.tsx # [MODIFY] 移除 profiles prop、传递与 profiles.map 生成的 ModelPicker 行
        ├── App.tsx                       # [MODIFY] worker 卡片展示 resolvedProvider / resolvedModel，回退到 provider / model
        └── components/Details.tsx        # [MODIFY] worker 详情展示 resolvedProvider / resolvedModel，回退到原字段
```

## Key Code Structures

仅在必要时新增的接口签名（不写实现）：

```ts
// backend/src/settings/store.ts
resolveDefinition(def: WorkerDefinitionSpec): LlmConfig;

// backend/src/session/factory.ts
resolveWorkerDefinition?: (def: WorkerDefinitionSpec) => LlmConfig;

// frontend/src/api.ts
interface WorkerDefinition {
  model: string;
  provider?: string;
  resolvedModel?: string;
  resolvedProvider?: string;
}
```

## Agent Extensions

### MCP

- **codegraph**
- Purpose: 使用 `codegraph_explore` 核对 `resolveModel`、`seedDefinitionModels`、`FacadeFactory` 及相关调用链，定位所有 profile key 依赖点。
- Expected outcome: 输出完整调用路径与文件位置，确认后端运行时没有遗漏的 profile 解析分支。

### SubAgent

- **code-explorer**
- Purpose: 排查受影响的测试、验证脚本与文档引用，尤其是 `worker-fast` / `worker-strong` 相关断言。
- Expected outcome: 列出需同步更新的测试与脚本文件及具体断言位置，避免回归。