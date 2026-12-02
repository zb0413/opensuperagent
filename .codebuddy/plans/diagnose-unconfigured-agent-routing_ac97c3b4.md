---
name: diagnose-unconfigured-agent-routing
overview: 定位初始化后 `/api/system` 返回 `agent="unconfigured"` 且 settings 中 `routing.router/worker=null` 的直接原因与触发链路，并给出验证与修复建议。
todos:
  - id: trace-state-chain
    content: 使用 [mcp:codegraph] 复核状态判定与初始化调用链
    status: completed
  - id: verify-config-sources
    content: 核对默认配置、本地配置与 legacy 路由来源
    status: completed
    dependencies:
      - trace-state-chain
  - id: deliver-diagnosis
    content: 输出根因、验证步骤与修复方向
    status: completed
    dependencies:
      - verify-config-sources
---

## 产品概述

分析当前项目初始化后后端出现 `agent="unconfigured"`，以及设置中 `routing.router/worker=null` 的根本原因，明确这是配置缺失、初始化流程差异还是状态判定逻辑导致。

## 核心需求

- 明确 `/api/system` 中 `agent` 字段的真实语义，区分它与 `agentType/engine` 的差异。
- 梳理 `agentMode`、`settings.ready`、`routing.router/worker` 之间的判定链路。
- 对比 `init`、`serve`、`config.yaml`、`config.example.yaml`、legacy `llm.json` 对模型路由初始化的影响。
- 给出可复核的证据、验证方式和修复方向，但不直接修改代码。

## 技术栈与约束

- 后端：Node.js、TypeScript。
- 配置：YAML 配置文件，支持 `${ENV_VAR}` 环境变量展开。
- 持久化：SQLite 或 PostgreSQL 中的 settings 状态。
- 当前阶段：只读诊断，不改动代码、配置或数据库。

## 诊断策略

先沿 `/api/system` 的返回字段反向追踪到 `agentMode` 与 `settings.ready`，再对比 `init` 和 `serve` 的启动职责，确认模型路由在哪个阶段被写入。最后核对默认配置、本地配置、legacy 配置和测试用例，判断当前现象是否为预期行为。

```mermaid
flowchart TD
    A["GET /api/system"] --> B["agent = app.agentMode"]
    B --> C{"hasTestFacade 或 settings.ready"}
    C -->|否| D["agent = unconfigured"]
    C -->|是| E["agent = llm"]
    F["settings.ready"] --> G["router 非 null 且 worker 非 null"]
    H["init"] --> I["建目录、迁移、导入 seed"]
    H --> J["不调用 App.create"]
    J --> K["不执行 seedModels"]
    L["serve"] --> M["App.create"]
    M --> N["seedModels(modelSeedFromConfig(config))"]
    N --> O{"配置中存在 model 且匹配 provider"}
    O -->|否| P["router/worker 保持 null"]
    O -->|是| Q["写入 router/worker 路由"]
```

## 核心分析结论

### 1. `agent` 字段表示 LLM 路由是否就绪

`backend/src/api/server.ts` 的 `GET /api/system` 返回：

- `agent: this.app.agentMode`
- `engine: this.app.engineMode`
- `agentType: this.app.engineMode`

`backend/src/app.ts` 中：

```ts
get agentMode(): "llm" | "unconfigured" {
  return this.hasTestFacade || this.settings.ready ? "llm" : "unconfigured";
}
```

因此 `agent="unconfigured"` 不是指 `agent_type` 未设置。`agent_type` 或 `engine` 对应的是 `pizza`/`pi` 运行后端；`agent` 对应的是模型路由是否已经配置完成。

### 2. `settings.ready` 直接依赖 router 与 worker 两条路由

`backend/src/settings/store.ts` 中：

```ts
get ready(): boolean {
  return !!this.state.routing.router && !!this.state.routing.worker;
}
```

默认 settings 结构中：

```ts
routing: {
  router: null,
  worker: null,
  watchdog: null,
  profiles: {},
}
```

所以只要 `routing.router` 或 `routing.worker` 任一为空，`settings.ready` 就是 `false`，进而 `/api/system` 返回 `agent="unconfigured"`。

### 3. `init` 不负责初始化模型路由

`backend/src/cli.ts` 的 `cmdInit()` 只做以下事情：

- 如果配置文件不存在，从 `config.example.yaml` 复制一份。
- `ensureDataDirs(config.instance.data_root)`。
- `Store.open(config)`。
- `importSeed(store, seedRoot)`，导入 worker 定义和 skills。
- 输出 `Init complete.`。

它没有调用 `App.create()`，也没有调用 `settings.seedModels()`。而模型路由 seed 只发生在 `backend/src/app.ts` 的 `App.create()` 中。因此，仅执行 `init` 后，settings 中的 `routing.router/worker` 仍会保持默认 `null`。

### 4. 示例配置本身没有可写入的 router/worker 路由

`backend/config.example.yaml` 中：

- provider 配置被注释。
- `router.provider`、`router.model` 被注释。
- `worker.provider`、`worker.model` 被注释。

`backend/src/config.ts` 的 `modelSeedFromConfig()` 只有在存在 `model` 且能匹配到 provider 时才生成 `ModelSelection`。如果 `model` 缺失，或者 provider 匹配不到，对应角色返回 `undefined`。

因此，即使后续 `serve` 调用了 `seedModels()`，示例配置也不会把 `router/worker` 从 `null` 填成非 `null`。

本地 `backend/config.yaml` 虽然声明了 provider，但使用 `${DEFAULT_PROVIDER}`、`${OPENAI_BASE_URL}`、`${OPENAI_API_KEY}`、`${OPENAI_MODEL_LIST}` 等环境变量，并且 `router` 与 `worker` 的 provider/model 仍是注释状态。因此它最多能 seed provider，不能 seed 默认 router/worker 路由。

如果环境变量未设置，`backend/src/env.ts` 的 `expandEnvReferences()` 还会直接抛出 `Missing environment variable`。

### 5. legacy `llm.json` 只在首次创建 settings 时生效

`backend/src/app.ts` 的 `App.create()` 会调用 `loadLlmConfig()`，并把结果传给 `SettingsStore.open()`。

`SettingsStore.open()` 的逻辑是：

- 如果数据库已有 settings 行，直接读取并返回。
- 如果没有 settings 行且存在 legacy LLM 配置，才用 `routerModel` 和 `workerModel` 初始化路由。

因此，如果数据库已经有 settings 记录，后续再放置 `secrets/llm.json` 或设置 `DEEPSEEK_API_KEY`，不会自动改写 router/worker。

### 6. `seedDefinitionModels()` 不能修复默认路由

`SettingsStore.seedDefinitionModels()` 只会初始化 `routing.profiles`，用于 worker 定义选择模型配置。它不会设置 `routing.router` 或 `routing.worker` 默认路由，所以不能让 `settings.ready` 变为 `true`。

### 7. 这是当前设计下的预期行为

`backend/test/runtime-guards.test.ts` 加载 `config.example.yaml` 后明确断言：

```ts
assert.equal(app.agentMode, "unconfigured");
```

`scripts/verify-npm-package.mjs` 也是在 `serve` 后显式调用 `saveRouting()` 设置 router/worker，才让后端进入可用状态。这进一步说明 `unconfigured` 是“未配置 LLM 模型路由”的预期结果，而不是 bug。

## 验证方式

- 调用 `GET /api/settings`，确认 `routing.router` 与 `routing.worker` 是否确实为 `null`。
- 检查实际加载的配置文件：显式 `--config`、`OPENSUPERAGENT_CONFIG`、项目根目录 `config.yaml`、`~/.opensuperagent/config.yaml`。
- 确认配置中是否存在有效的 `router.model` 与 `worker.model`。
- 确认配置引用的 provider 名称、派生 id、`models` 列表是否一致。
- 如果使用 legacy 配置，确认数据库是否已有 settings 行；若已有，legacy 配置不会覆盖。
- 通过控制台或 `PUT /api/settings/routing` 同时配置 router 与 worker 后，再检查 `GET /api/system`，`agent` 应变为 `llm`。

## 修复方向

- 最小修复：在配置文件中补全 provider、router provider/model、worker provider/model，并重启 `serve`。
- 快速修复：在控制台设置模型路由，确保 router 和 worker 同时配置。
- 产品改进：如果希望 `init` 后即处于可用状态，可让 `init` 复用 `App.create()` 的 seed 逻辑，或在 `init` 结束时明确提示仍需配置模型路由。
- 兼容注意：`saveRouting()` 要求 router 与 worker 同时配置或同时为空，不能只配置其中一个。

## 只读核查文件

本次不修改任何文件，仅列出证据来源：

- `backend/src/api/server.ts`：定义 `GET /api/system` 返回字段。
- `backend/src/app.ts`：定义 `agentMode`，并在 `App.create()` 中执行模型 seed。
- `backend/src/settings/store.ts`：定义默认 routing、`ready` 判定、legacy 初始化、`seedModels`、`saveRouting`。
- `backend/src/config.ts`：定义配置 schema、配置发现顺序、`modelSeedFromConfig()`。
- `backend/src/env.ts`：定义环境变量展开与缺失变量报错。
- `backend/src/cli.ts`：定义 `init` 与 `serve` 的不同职责。
- `backend/src/llm/client.ts`：定义 legacy `llm.json` 与环境变量 LLM 配置加载。
- `backend/config.example.yaml`：初始化复制的默认示例配置，模型路由项均被注释。
- `backend/config.yaml`：本地配置，provider 依赖环境变量且 router/worker 未配置。
- `backend/test/runtime-guards.test.ts`：证明 `unconfigured` 是测试覆盖的预期状态。
- `scripts/verify-npm-package.mjs`：证明验证流程通过显式 `saveRouting()` 激活路由。
- `frontend/src/pages/SystemPage.tsx`、`frontend/src/locales/zh.ts`、`frontend/src/locales/en.ts`：前端展示 `agent` 状态文案。

## MCP

- **codegraph**
- Purpose: 复核 `agentMode`、`settings.ready`、`seedModels`、`init`、`serve` 之间的调用链和状态流。
- Expected outcome: 得到跨文件的一致证据链，确认根因不是局部误判。