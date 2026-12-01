---
name: router-watchdog-model-agent-config
overview: 让 Router/Watchdog 可独立配置 agent_type 与模型；config.yaml 增加 provider 列表和按角色模型选择，启动时幂等播种到 runtime.json，且不覆盖控制台已有配置。
todos:
  - id: config-schema
    content: 使用 [mcp:codegraph] 复核调用链，扩展 ConfigSchema 与模型配置环境变量展开
    status: completed
  - id: store-seed-routing
    content: 扩展 RoutingSchema 与 resolve，新增 seedModels 幂等播种并修复 saveRouting
    status: completed
    dependencies:
      - config-schema
  - id: agent-model-dispatch
    content: 实现角色级 agent_type 回退、facade owner 扩展与多运行时加载
    status: completed
    dependencies:
      - config-schema
      - store-seed-routing
  - id: app-wiring
    content: App 接入播种，Router/Watchdog 会话传入角色级配置
    status: completed
    dependencies:
      - store-seed-routing
      - agent-model-dispatch
  - id: config-docs
    content: 更新两份配置示例、README 与前端 Watchdog 路由展示
    status: completed
    dependencies:
      - config-schema
  - id: tests-verify
    content: 补充配置、播种、角色模型测试并运行验证
    status: completed
    dependencies:
      - app-wiring
      - config-docs
---

## 用户要求

- 在 `backend/config.yaml` 中，Router 与 Watchdog 可以各自独立配置 `agent_type` 和模型。
- 新增模型配置列表，并在初始化时使用。

## 澄清结果

- 模型配置列表采用「Provider 列表 + 各自路由」形态：定义一组 provider（id / name / protocol / baseUrl / apiKey / models / maxTokens），并在 `router` / `watchdog` / `worker` 段各自指定使用哪个 provider + model，启动时播种到 `runtime.json`。
- 初始化策略为「只填充未配置」：仅当对应项仍是默认空值时写入，控制台已配置的保持不变，与现有 `connections` 播种一致。

## 产品概述

把原本只能依赖 Web 控制台配置的模型 Provider 与路由前移到实例配置文件。配置文件可声明多个模型服务及其密钥（支持 `${ENV_VAR}`），并为 Router、Watchdog、默认 Worker 分别绑定模型；Router 与 Watchdog 还能分别选择 `pizza` 或 `pi` 执行引擎。进程启动时将这些配置以幂等方式补入运行时设置，不覆盖控制台已有设置。

## 核心功能

- Provider 列表：声明多个模型服务，密钥用环境变量引用，启动播种进 `runtime.json`。
- 角色级模型路由：Router / Watchdog / Worker 各自指定 provider + model；Watchdog 未配置时回退 Router 模型，保持旧行为。
- 角色级 agent_type：Router / Watchdog 可覆盖 `supervisor.agent_type`，回退链为角色值 → 全局值 → `pizza`。
- 幂等初始化：provider 按 id、路由按 selection 是否为 null 判断，只填未配置项，原子写入且不输出密钥明文。
- 兼容与可视：保留旧 `models.router` 字符串与 `agent.engine` 兼容逻辑；控制台路由编辑器可展示并编辑 Watchdog 路由。

## 技术栈

沿用现有后端栈：Node.js + TypeScript（ESM）、zod、`yaml`、`node:test` + `node:assert/strict`。播种复用 `SettingsStore.commit()` 的原子写入与 0600 权限机制，不引入新依赖。前端沿用 React + TypeScript。

## 实现方式

策略：配置加载阶段扩展 schema 并在解析前展开环境变量；`App` 构造阶段把 Provider 与角色路由播种进现有 `SettingsStore`；会话层把 Watchdog 从「复用 Router 路由」改为独立 owner，并让角色级 `agent_type` 贯穿到运行时初始化与会话创建。

关键决策与权衡：

- **复用既有 schema 而非另建体系**：从 `settings/store.ts` 导出 `ModelSelectionSchema` 并复用 `ProviderSchema`，`config.ts` 已通过 `AdaptersSchema` 建立对 store 的单向依赖，不会形成循环；避免字段漂移。
- **环境变量先展开后校验**：`baseUrl` 的 `httpUrl` 带 transform 与校验，占位符必须先替换；仅对新增的模型配置段展开，延续 `connections` 的单遍、不递归策略。
- **Watchdog 路由可选并回退 Router**：`RoutingSchema` 新增 `watchdog: nullable().default(null)`；`resolve("watchdog")` 返回 `routing.watchdog ?? routing.router`，因此旧配置与未配置场景行为不变。
- **播种与控制台写入并存**：`seedModels` 按 id / null 判定只补缺项，一次 `commit()`；`saveRouting` 在输入未携带 `watchdog` 字段时保留现值，避免旧前端保存时清空已播种的 Watchdog 路由。
- **运行时按实际类型加载**：`ensureAgentRuntime` 目前只加载 `supervisor.agent_type` 一种；改为加载「全局 + Router + Watchdog + 所有启用 Worker 定义」去重后的类型集合，避免因角色覆盖导致会话创建时缺少 SDK。
- **模型名参数语义不变**：`sessions.open` 的 `model` 仍是 profile 字符串（仅用于事件展示），真实模型由 `resolve(owner)` 从 `runtime.json` 决定，因此不影响现有按 Run 快照的行为。

性能与可靠性：配置解析与播种仅在启动执行一次，复杂度 O(provider 数 + 角色数)；`seedModels` 只在确实发生写入时调用一次 `commit()`，重复启动不产生多余 fsync 或 revision 膨胀。热路径无额外开销。

## 实施注意事项

- `resolveModel` 的 owner 联合类型必须同时扩展到三处：`settings/store.ts:resolve`、`session/factory.ts:AgentFactoryDeps`、`pizza-agent.ts` 与 `pi-agent.ts` 的 deps 类型；两个 facade 的 `isRouter || isWatchdog ? "router" : "worker"` 映射都要改为 `isWatchdog ? "watchdog" : isRouter ? "router" : "worker"`，否则 Watchdog 无法用独立模型。
- `RoutingSchema` 新增字段后，同步更新 `Schema` 中 `routing` 的对象默认值与 `ready` 判定（仍保持 router 与 worker 必需、watchdog 可选）；`removeProvider` 的占用检查要纳入 watchdog 路由。
- `saveRouting` 的 `!!router === !!worker` 校验保留；只在字段缺省时合并旧 watchdog，不放松原有约束。
- Legacy 兼容不可破坏：`models.router` 字符串继续保留供 `console-view.ts` 回退展示；`loadConfig` 中 `agent.engine → supervisor.agent_type` 逻辑不动；新增段用 `.prefault({})` 保证旧配置零行为变化。
- 播种事件只记录是否有写入与角色名，不打印 apiKey；沿用 `settings.redact()` 既有脱敏约定。
- 不重构无关逻辑；前端仅在 `ModelRouting` 增加可选 `watchdog` 并加一个 picker，保留原提交流程。
- 测试全部使用本地 mock LLM，不访问真实服务，不依赖全局 CLI。

## 架构设计

```mermaid
flowchart LR
  A[config.yaml providers + 角色路由/agent_type] --> B[loadConfig 展开 ENV 变量]
  B --> C[App 构造器]
  C --> D[SettingsStore.seedModels 幂等播种]
  D --> E[runtime.json 0600 原子写入]
  C --> F[角色 agent_type 解析]
  F --> G[Router/Watchdog/Worker 会话 open]
  G --> H[Pizza 或 Pi facade]
  H --> I[resolveModel owner router/watchdog/worker]
  I --> E
```

## 目录结构

```text
d:/my_git/opensuperagent/
├── backend/
│   ├── src/
│   │   ├── config.ts                 # [MODIFY] 导出/复用 ModelSelectionSchema 与 ProviderSchema；ConfigSchema 增加 models.providers、router.model/agent_type、watchdog.model/agent_type、worker.model；对模型配置段在 parse 前执行 expandEnvReferences；保留 legacy models.router 与 agent.engine。
│   │   ├── settings/
│   │   │   └── store.ts              # [MODIFY] 导出 ModelSelectionSchema；RoutingSchema 增加 watchdog；resolve 支持 watchdog 且回退 router；新增 seedModels 幂等播种；saveRouting 缺省时保留 watchdog；removeProvider 纳入 watchdog 占用检查。
│   │   ├── agent-type.ts             # [MODIFY] 新增角色级 agent_type 解析辅助（角色值缺省回退全局值），复用 parseAgentType 校验。
│   │   ├── app.ts                    # [MODIFY] 构造阶段调用 seedModels 并发系统事件；router/watchdog 会话使用角色级 agent_type 与 model；start 时按实际使用的 agent 类型集合加载运行时。
│   │   ├── router/loop.ts            # [MODIFY] open("router") 改用 config.router.agent_type 与 config.router.model 回退值。
│   │   ├── watchdog/index.ts         # [MODIFY] open(WATCHDOG_OWNER) 传入 config.watchdog.agent_type 与 config.watchdog.model 回退值。
│   │   ├── session/factory.ts        # [MODIFY] AgentFactoryDeps.resolveModel 的 owner 联合类型加入 watchdog。
│   │   ├── session/pizza-agent.ts    # [MODIFY] deps 类型扩展；resolveModel 按角色映射 owner，modelId 按 worker/非 worker 取 workerModel/routerModel。
│   │   └── session/pi-agent.ts       # [MODIFY] 与 pizza-agent 同步的角色 owner 映射与类型扩展。
│   ├── config.yaml                   # [MODIFY] 增加 models.providers 示例、router/watchdog/worker 模型与 agent_type 示例及注释，密钥用 ${ENV_VAR}。
│   ├── config.example.yaml           # [MODIFY] 同步配置示例与说明，更新 agent_type 全局/角色覆盖语义。
│   ├── README.md                     # [MODIFY] 说明 provider 列表、角色路由与角色 agent_type 的优先级及只填充未配置策略。
│   ├── README.en.md                  # [MODIFY] 同步英文说明。
│   └── test/
│       ├── config.test.ts            # [MODIFY] 覆盖新段解析、provider 环境变量展开、缺变量报错、旧配置兼容。
│       ├── settings.test.ts          # [MODIFY] 覆盖 seedModels 只补缺项、幂等、不覆盖控制台配置、watchdog 路由解析、saveRouting 保留 watchdog。
│       ├── runtime-config.test.ts    # [MODIFY] 覆盖角色 agent_type 覆盖与回退链。
│       └── model-routing.test.ts     # [MODIFY] 用 mock LLM 验证 Watchdog 使用独立模型与 agent_type。
└── frontend/src/
    ├── api.ts                        # [MODIFY] ModelRouting 增加可选 watchdog 字段。
    └── components/ModelSettings.tsx  # [MODIFY] RoutingEditor 增加 Watchdog 模型选择器，沿用既有保存流程。
```

## 关键代码结构

```ts
// settings/store.ts —— 新增导出与契约
export const ModelSelectionSchema = Z.object({
  providerId: Z.string(),
  model: Z.string().trim().min(1).max(200),
});
// RoutingSchema 新增字段: watchdog: ModelSelectionSchema.nullable().default(null)
seedModels(input: {
  providers?: Provider[];
  routing?: {
    router?: ModelSelection | null;
    worker?: ModelSelection | null;
    watchdog?: ModelSelection | null;
  };
}): boolean;
resolve(owner: "router" | "worker" | "watchdog", profile?: string): LlmConfig;
```

```ts
// config.ts —— AppConfig 新增片段（z.infer 自动推导）
models: { router: string; providers: Provider[] };
router: { instructions: string; agent_type?: AgentType; model?: ModelSelection };
watchdog: { agent_type?: AgentType; model?: ModelSelection };
worker: { model?: ModelSelection };
```

## Agent Extensions

### MCP

- **codegraph**
- Purpose: 实现前复核 `resolveModel`、`agent_type`、路由播种与会话创建的完整调用链及影响文件。
- Expected outcome: 输出准确的影响清单与调用路径，确认两处 facade、store、app、config 的改动无遗漏。