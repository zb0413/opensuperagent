---
name: runtime-settings-to-database
overview: 将 SettingsStore 的持久化从 `<data_root>/secrets/runtime.json` 迁移到 Prisma 数据库；启动时由 config.yaml（用户写作 config.yml）直接 seed 到数据库，控制台写入也落库，密钥继续按 JSON 明文存储且接口仍脱敏。
todos:
  - id: verify-call-sites
    content: 使用 [subagent:code-explorer] 核对设置调用点与生成客户端影响
    status: completed
  - id: add-settings-schema
    content: 新增 settings 模型及 SQLite/PostgreSQL 迁移并生成客户端
    status: completed
    dependencies:
      - verify-call-sites
  - id: implement-settings-repo
    content: 新增 SettingsRepo 并注册到 Store
    status: completed
    dependencies:
      - add-settings-schema
  - id: refactor-settings-store
    content: 改造 SettingsStore 为数据库加载与异步串行写入
    status: completed
    dependencies:
      - implement-settings-repo
  - id: wire-async-call-sites
    content: 更新 App、API、脚本和测试为 await 写入
    status: completed
    dependencies:
      - refactor-settings-store
  - id: update-tests-and-docs
    content: 改写设置测试为数据库断言并更新文档注释
    status: completed
    dependencies:
      - wire-async-call-sites
---

## 用户需求

将当前写入 `<data_root>/secrets/runtime.json` 的设置数据迁移为写入数据库；设置来源改为从项目配置文件 `config.yaml`（用户称 `config.yml`）导入数据库，不再读写 `runtime.json`。

## 核心功能

- Provider、模型路由（Router/Worker/Watchdog/profiles）、GitHub/Feishu/Webhook Adapter 配置统一保存到数据库。
- 启动时若数据库无设置记录，则从 `config.yaml` / `config.example.yaml` 中的 `providers`、`connections` 和角色模型配置 seed 到数据库；已有控制台设置保持不被覆盖。
- 控制台新增/修改 Provider、路由、Adapter 时写入数据库，接口行为与当前一致。
- Provider 与 Adapter 密钥继续按 JSON 明文存入数据库字段；`GET /api/settings` 和其他响应继续脱敏，不向浏览器返回密钥。
- 旧 `runtime.json` 不再参与读写，不执行回灌，也不自动删除，避免误删用户配置。

## Tech Stack Selection

- 沿用现有后端技术栈：Node.js + TypeScript、Prisma 6、Zod、node:test。
- 数据库沿用现有 SQLite 默认实现与 PostgreSQL 可选实现；不新增依赖。
- 前端无需改动：设置接口路径和脱敏响应结构保持不变。

## Implementation Approach

### 总体策略

在 Prisma 中新增 singleton `Settings` 表，用一行记录保存完整设置 JSON（含 `version`、`revision`、`providers`、`routing`、`adapters`）。`SettingsStore` 保留内存缓存以保证现有同步读取接口不变；所有写操作改为 async，在同步更新内存 state 与 revision 后，通过内部 Promise 队列串行写入数据库，避免并发写丢更新。

### 关键决策

- **数据模型**：使用固定主键 `id = "runtime"` 的单行表，`data TEXT/String` 保存 `JSON.stringify(Settings)`。该方式复用现有 `WorkerDefinition.spec TEXT` 范式，避免为 Provider/Adapter 建多张关系表导致过度设计。
- **读取性能**：`adapters`、`routing`、`provider()`、`resolve()`、`snapshot()`、`redact()` 等仍读内存缓存，时间复杂度 O(1)/O(n) 与现状一致；数据库只在启动加载和写入时使用。
- **写入一致性**：写操作频率低，每次 mutation 一次 `upsert`。Promise 队列保证多次 API 写按内存更新顺序落库，保留现有 revision 语义。
- **配置 seed**：保留现有 `modelSeedFromConfig()`、`seedConnections()`、`seedModels()` 的幂等和“不覆盖控制台设置”语义，但落库目标从文件改为数据库。
- **兼容边界**：保留 `legacyLlm`（`loadLlmConfig()` / `llm.json`）作为数据库无记录时的兼容默认值，并随首次设置写入落库；不再依赖 `runtime.json`。

### 数据流

```mermaid
flowchart LR
  A[App.create] --> B[Store.open]
  B --> C[SettingsStore.open]
  C --> D[SettingsRepo.get]
  D --> E[(Database settings row)]
  A --> F[config.yaml seed]
  F --> C
  G[API PUT/DELETE] --> H[SettingsStore async mutator]
  H --> I[Write queue]
  I --> J[SettingsRepo.upsert]
  J --> E
  K[Adapters / Router / Workers] --> L[SettingsStore sync getters]
  L --> M[(In-memory state)]
```

## Implementation Notes

- `SettingsStore` 删除全部 `node:fs` 读写、`file` 字段和 `chmod` 逻辑；保留所有 Zod schema、`secretFields`、`snapshot()`、`redact()` 的脱敏语义。
- Prisma 写入为异步：`saveProvider`、`removeProvider`、`saveRouting`、`saveAdapter`、`seedConnections`、`seedModels` 均返回 `Promise`；调用方必须 `await`。
- 需要更新全部同步调用点：`backend/src/api/server.ts`、`backend/src/app.ts`、`backend/scripts/verify-native-live.ts`、`backend/scripts/verify-catalog-live.ts`，以及测试/helpers：`adapters.test.ts`、`feishu-websocket.test.ts`、`ingress-fanout.test.ts`、`model-routing.test.ts`、`pizza-runtime.test.ts`、`runtime-guards.test.ts`、`thread-roles.test.ts`、`worker-tools-runtime.test.ts`、`helpers/pi.ts`、`helpers/pizza.ts`。
- `App` 构造函数不能 `await`，因此在 `App.create()` 中完成 `SettingsStore.open()`、构造 `App`、再 `await settings.seedConnections()` / `await settings.seedModels()`；事件在 `app.events` 可用后发送，保持当前启动日志行为。
- 生成客户端位于 `backend/src/generated/prisma-sqlite` 与 `backend/src/generated/prisma-postgresql`，修改 schema 后运行 `npm run prisma:generate` 覆盖。
- 日志与错误中继续使用 `settings.redact()`；不要把 `snapshot()` 之外的密钥返回到 API，不要在测试失败信息中打印完整 JSON。
- 旧 `runtime.json` 保留在用户磁盘上但不再被读取或写入；文档中明确配置现在保存在数据库。

## Architecture Design

- `Store` 继续作为数据库入口，新增 `settings` repo；`SettingsStore` 作为设置领域层，封装 Zod 校验、内存缓存、脱敏和数据库持久化。
- API、channels、router/worker 仍依赖 `SettingsStore` 公共接口，不直接访问 Prisma。
- `config.ts` 继续负责解析 `${ENV_VAR}` 与生成 seed；`App.create()` 负责把 seed 应用到 DB-backed `SettingsStore`。

## Directory Structure Summary

本改动新增数据库模型和 repo，重写设置持久化层，并更新启动、API、测试、脚本和文档注释。

```text
backend/
├── prisma/
│   ├── sqlite/
│   │   ├── schema.prisma                         # [MODIFY] 新增 Settings singleton 模型，字段 id/data/updatedAt，映射到 settings 表。
│   │   └── migrations/
│   │       └── 20260101000007_settings/
│   │           └── migration.sql                 # [NEW] SQLite 创建 settings 表，id 主键，data TEXT，updated_at TEXT。
│   └── postgresql/
│       ├── schema.prisma                         # [MODIFY] 与 SQLite schema 同步新增 Settings 模型。
│       └── migrations/
│           └── 20260101000007_settings/
│               └── migration.sql                 # [NEW] PostgreSQL 创建 settings 表，字段类型使用 TEXT。
├── src/
│   ├── generated/
│   │   ├── prisma-sqlite/
│   │   │   ├── index.d.ts                        # [MODIFY] 由 prisma generate 重新生成，包含 settings delegate 类型。
│   │   │   ├── index.js                          # [MODIFY] 由 prisma generate 重新生成。
│   │   │   └── schema.prisma                     # [MODIFY] 由 prisma generate 重新生成。
│   │   └── prisma-postgresql/
│   │       ├── index.d.ts                        # [MODIFY] 由 prisma generate 重新生成，包含 settings delegate 类型。
│   │       ├── index.js                          # [MODIFY] 由 prisma generate 重新生成。
│   │       └── schema.prisma                     # [MODIFY] 由 prisma generate 重新生成。
│   ├── storage/
│   │   ├── index.ts                              # [MODIFY] 导入 SettingsRepo，新增 readonly settings 并实例化。
│   │   └── repos/
│   │       └── settings.ts                       # [NEW] 数据库访问封装：get() 读取 singleton 行；upsert() 写入 JSON data 与 updatedAt。
│   ├── settings/
│   │   └── store.ts                              # [MODIFY] 移除 runtime.json 文件 IO；新增 open() 从 DB 加载；写操作改 async 并用队列串行落库；保留同步读取与脱敏接口。
│   ├── app.ts                                    # [MODIFY] 构造时接收 SettingsStore；在 App.create() 中加载设置、构造 App、await config seed 并发出系统事件。
│   └── api/
│       └── server.ts                             # [MODIFY] settings providers/routing/adapters 写接口改为 await。
├── scripts/
│   ├── verify-native-live.ts                     # [MODIFY] 改用 SettingsStore.open/App.create，并 await saveProvider/saveRouting。
│   └── verify-catalog-live.ts                    # [MODIFY] 改用 SettingsStore.open/App.create，并 await saveProvider/saveRouting。
└── test/
    ├── settings.test.ts                          # [MODIFY] 去掉 settings.file/0600/0700 断言；改为检查 DB 行、密钥落库、API 不泄露、config seed 幂等与 revision。
    ├── adapters.test.ts                          # [MODIFY] 对 settings.saveAdapter 等操作补充 await。
    ├── feishu-websocket.test.ts                  # [MODIFY] 对 settings 写操作补充 await。
    ├── ingress-fanout.test.ts                    # [MODIFY] 对 settings 写操作补充 await。
    ├── model-routing.test.ts                     # [MODIFY] 对 settings 写操作补充 await。
    ├── pizza-runtime.test.ts                     # [MODIFY] 对 settings 写操作补充 await。
    ├── runtime-guards.test.ts                    # [MODIFY] 对 settings 写操作补充 await。
    ├── thread-roles.test.ts                      # [MODIFY] 对 settings 写操作补充 await。
    ├── worker-tools-runtime.test.ts              # [MODIFY] 对 settings 写操作补充 await。
    └── helpers/
        ├── pi.ts                                 # [MODIFY] 对 settings 写操作补充 await。
        └── pizza.ts                              # [MODIFY] 对 settings 写操作补充 await。

README.md                                        # [MODIFY] 更新模型/Provider 配置说明：从 runtime.json 改为数据库保存与 config.yaml seed。
README.en.md                                     # [MODIFY] 同步英文说明。
backend/config.yaml                              # [MODIFY] 更新 providers/connections 注释：写入数据库而非 runtime.json。
backend/config.example.yaml                     # [MODIFY] 同步示例配置注释。
```

## Key Code Structures

```ts
interface SettingsRecord {
  id: "runtime";
  data: string;
  updatedAt: string;
}

class SettingsRepo {
  get(): Promise<SettingsRecord | null>;
  upsert(data: unknown, updatedAt: string): Promise<void>;
}

class SettingsStore {
  static open(store: Store, legacy: LlmConfig | null): Promise<SettingsStore>;
  saveProvider(input: unknown): Promise<unknown>;
  removeProvider(id: string): Promise<unknown>;
  saveRouting(input: unknown): Promise<unknown>;
  saveAdapter(name: string, input: unknown): Promise<unknown>;
  seedConnections(input: unknown): Promise<boolean>;
  seedModels(input: unknown): Promise<boolean>;
}
```

## Agent Extensions

### SubAgent

- **code-explorer**
- Purpose: 在设计实施前复核 `SettingsStore` 写操作调用点、启动时配置 seed 链路、Prisma 生成文件与测试影响范围。
- Expected outcome: 确认所有需要改为 `await` 的调用点和所有需要新增/修改的文件，避免遗漏导致构建或测试失败。