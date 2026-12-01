---
name: prisma-storage-migration
overview: 将后端存储从 node:sqlite 原生 SQL 完全迁移到 Prisma Client，支持 SQLite/PostgreSQL 双数据库（默认 SQLite），采用双 provider schema + Prisma 原生 migrations 目录，配置通过 YAML + 环境变量，不兼容旧数据。
todos:
  - id: prisma-schema-migrations-config
    content: 新增双 provider schema 与迁移目录、database 配置、依赖及生成脚本
    status: completed
  - id: storage-core-async
    content: 实现双客户端工厂、异步 Store、ALS 事务与启动迁移执行
    status: completed
    dependencies:
      - prisma-schema-migrations-config
  - id: rewrite-repos
    content: 用 [mcp:codegraph] 定位调用点并重写 10 个仓储为 Prisma 异步接口
    status: completed
    dependencies:
      - storage-core-async
  - id: asyncify-callers
    content: 将 App/CLI/EventBus 及各服务改为 await 调用并移除 store.db
    status: completed
    dependencies:
      - rewrite-repos
  - id: tests-packaging
    content: 改造测试与打包脚本，使用 [subagent:code-explorer] 审计原始 SQL 残留
    status: completed
    dependencies:
      - asyncify-callers
  - id: verify-dual-db
    content: 运行 typecheck/build/test 双库验证并补齐配置文档
    status: completed
    dependencies:
      - tests-packaging
---

## 产品概述

对后端持久化存储进行统一改造：存储层同时支持 SQLite 与 PostgreSQL 两种数据库，默认使用 SQLite；通过配置即可切换数据库；数据库结构变更以独立迁移文件的形式集中存放于专门目录，并为两种数据库分别提供可用的迁移脚本。

## 核心功能

- 统一存储入口：业务代码只通过仓储接口读写数据，不再直接执行数据库语句；仓储接口异步化。
- 双数据库兼容：同一套数据模型分别适配 SQLite 与 PostgreSQL，默认 SQLite；通过 YAML 配置与外部环境变量覆盖连接信息（数据库类型、连接地址）。
- 迁移文件拆分：结构迁移从内联脚本拆出，按版本独立成文件并集中于迁移目录；SQLite 与 PostgreSQL 各有对应的迁移文件，全新初始化即可使用。
- 启动即迁移：服务与命令行启动时自动完成建表与结构升级，无需人工干预。
- 存量数据处理：不兼容旧版本地数据，升级后重新初始化即可。
- 兼容范围：主业务库全部纳入新存储层；独立的会话事件文件属于外部既有格式，保持原读取方式不变。

## 技术栈选型

- 沿用现有技术栈：Node.js >= 22.19、TypeScript 5.8（NodeNext / ESM / strict / verbatimModuleSyntax / noUnusedLocals）。
- 新增 Prisma（建议 6.x）：`prisma` CLI 作为运行时依赖（启动迁移需要），客户端生成器按 provider 生成两套；SQLite 为默认 provider，PostgreSQL 为可选 provider。
- `node:sqlite`（`DatabaseSync`）仅保留用于读取 Pizza 会话事件文件（`backend/src/session/manager.ts:194-208` 的独立 SQLite 文件，非 Store schema），从主存储层彻底移除。

## 实现思路（含关键决策与权衡）

1. **双 provider 客户端**：Prisma 客户端在生成期绑定 provider，无法运行时切换。方案为维护两份结构一致的 schema——`backend/prisma/sqlite/schema.prisma`（`provider = "sqlite"`）与 `backend/prisma/postgresql/schema.prisma`（`provider = "postgresql"`），分别生成到 `backend/src/generated/prisma-sqlite/` 与 `backend/src/generated/prisma-postgresql/`。`backend/src/storage/client.ts` 按配置用字面量路径动态 `import()` 对应客户端并注入连接 URL，返回统一接口 `PrismaLikeClient`。权衡：两套 schema 模型重复，用一个共享脚本从模板生成两份以 DRY；生成产物在构建期产出，随包发布。
2. **迁移目录**：采用 Prisma 原生结构 `backend/prisma/{sqlite,postgresql}/migrations/<timestamp>_name/migration.sql` 与各自 `migration_lock.toml`。因不需要兼容旧库，原 7 个迁移中的 `json_remove/json_set`、`INSERT OR IGNORE ... SELECT`、`ROW_NUMBER() OVER`、`strftime('now')`、`rowid` 回填等数据迁移逻辑全部删除，迁移退化为纯 DDL + 索引，双库 SQL 差异缩到最小（`BLOB`→`Bytes`、`TEXT` 通用、UUID 用 `TEXT`/`TEXT PRIMARY KEY` 而非原生 UUID）。
3. **Prisma 无法表达的部分**：部分唯一索引 `one_active_run`、`one_command_per_task` 不在 schema 中声明，仅在两份 `migration.sql` 中手写（SQLite/PostgreSQL 均支持 `CREATE UNIQUE INDEX ... WHERE`）；在文档注明后续变更走手写迁移，运行时统一用 `migrate deploy`，避免 `migrate dev` 判定漂移。JSON 列保持 `String` + 手动序列化，避免 Prisma `Json` 在两 provider 上的行为差异；`json_extract` 类查询改为取回后在 JS 中解析。
4. **异步化策略（最大影响面）**：Prisma API 全异步，现有 Store/仓储/服务全同步。采取「存储层异步、入口隔离」：`Store.open()` 变为异步（创建客户端 + 执行迁移），`App` 增加 `static async create(config, opts)` 工厂并持有已打开的 Store，构造函数保持同步签名以减小对依赖注入的破坏；`cli.ts` 三个命令入口与测试 harness 改为 `await App.create(...)`。仓储方法、跨仓储事务与全部直接 `store.db` 调用点改为 `async/await`。
5. **事务与连接一致性**：引入 `AsyncLocalStorage<PrismaLikeClient>`——`Store.transaction(fn)` 用 `prisma.$transaction(async (tx) => als.run(tx, () => fn()))`；仓储统一从 `currentClient()` 取客户端，从而事务内调用多个仓储仍共用同一连接，保留原 `withTransaction` 的 SAVEPOINT 语义与原子性。
6. **事件总线**：`EventBus.emit()` 改为异步（`await` 持久化 journal），内存监听器通知仍同步；调用点补 `await`。`latestAt()/list()` 改为异步并归入仓储。
7. **无原始 SQL 残留**：将 console-view、worker/loop、router/tools、execution/runner、delivery、feishu adapter、llm/tools-router、supervisor 等处的 `store.db.prepare(...)` 提升为仓储方法（如 `findByIds`、`countPending`、`updateWorkspacePath`、`healthCheck`），业务层不再持有 `Db`。`rowid` 排序改为 `ORDER BY created_at, id`（inbox）与 `ORDER BY created_at DESC, id DESC`（runs）；动态 `IN (?)` 改为 `{ in: ids }`；`result.changes` 改为 `updateMany/deleteMany` 返回计数；`SELECT 1` 用 `$queryRaw`。
8. **启动迁移执行**：`Store.open()` 中用 `spawnSync(process.execPath, [prismaCli, "migrate", "deploy", "--schema", schemaPath])`，连接串由环境变量注入（SQLite 为 `file:<abs-path>`，PostgreSQL 为配置 URL）；SQLite 需先 `mkdirSync(dirname)`。避免引入程序化迁移框架。
9. **配置与打包**：`ConfigSchema` 新增 `database: { provider: z.enum(["sqlite","postgresql"]).default("sqlite"), url: z.string().optional() }`；`loadConfig()` 增加 `DATABASE_URL` / `OPENSUPERAGENT_DB_PROVIDER` 覆盖。根 `package.json` 的 `files` 增加 `backend/prisma` 与 `backend/src/generated`（或等价的 dist 产物路径）；`build:backend` 前先对两份 schema 执行 `prisma generate`；`prepare-package.mjs` 与 `verify-npm-package.mjs` 校验生成客户端与迁移文件已入包。

### 性能与可靠性

- 迁移与客户端生成只在启动/构建期执行，不在请求热路径；仓储查询为 O(索引查找)，用 Prisma 关系查询替代原 N+1 手写循环（如 thread events 关联）。
- `$transaction` 回调内部同步执行、避免嵌套长事务；`AsyncLocalStorage` 开销可忽略。
- 连接 URL、密钥不打印日志；迁移执行输出仅透传 prisma CLI 的摘要，失败时抛出明确错误并阻断启动。

## 架构设计

```mermaid
flowchart TD
  YAML[config.yaml + 环境变量] --> CFG[config.ts: database.provider/url]
  CFG --> STORE[Store.open 异步]
  STORE --> CLIENT[client.ts 动态导入生成客户端]
  CLIENT --> SQLITE[prisma-sqlite 生成客户端]
  CLIENT --> PG[prisma-postgresql 生成客户端]
  STORE --> MIG[migrate deploy 按 provider 选 schema]
  MIG --> SQLDIR[(prisma/sqlite/migrations)]
  MIG --> PGDIR[(prisma/postgresql/migrations)]
  STORE --> ALS[AsyncLocalStorage 当前客户端]
  ALS --> REPOS[10 个 Prisma 仓储]
  REPOS --> BIZ[app/cli/事件总线/各服务 await]
  SESSION[session/manager.ts 独立事件库] -.保留.-> NODESQLite[node:sqlite]
```

## 目录结构

```
backend/
├── prisma/                                      # [NEW] Prisma 配置与迁移根目录
│   ├── sqlite/
│   │   ├── schema.prisma                        # [NEW] SQLite provider 数据模型；生成器输出到 src/generated/prisma-sqlite
│   │   └── migrations/                          # [NEW] 原生迁移目录；按版本独立文件（纯 DDL + 部分唯一索引）
│   │       ├── migration_lock.toml              # [NEW] provider = "sqlite"
│   │       └── <ts>_<name>/migration.sql        # [NEW] 每版本一个迁移（对应原 7 个逻辑步骤）
│   └── postgresql/
│       ├── schema.prisma                        # [NEW] PostgreSQL provider；模型与 sqlite 版一致，Bytes/索引语句适配
│       └── migrations/                          # [NEW] 同上，provider = "postgresql"
├── src/
│   ├── generated/
│   │   ├── prisma-sqlite/                       # [NEW] 构建期 prisma generate 产物（随包发布）
│   │   └── prisma-postgresql/                   # [NEW] 同上
│   ├── storage/
│   │   ├── client.ts                            # [NEW] 动态导入并实例化客户端；PrismaLikeClient 接口；ALS 上下文
│   │   ├── db.ts                                # [MODIFY] 移除 DatabaseSync/rows/row/withTransaction，保留少量类型别名
│   │   ├── migrate.ts                           # [MODIFY] 改为按 provider spawn prisma migrate deploy，注入 DATABASE_URL
│   │   ├── migrations.ts                        # [DELETE] 内容拆分到 prisma/*/migrations
│   │   ├── index.ts                             # [MODIFY] Store.open 异步；transaction 走 $transaction + ALS；仓储注入
│   │   └── repos/                               # [MODIFY] 10 个仓储全部改用 Prisma Client API 并异步化；新增吸收外部 SQL 的方法
│   ├── config.ts                                # [MODIFY] ConfigSchema 增加 database；loadConfig 增加环境变量覆盖
│   ├── app.ts                                   # [MODIFY] 新增 static async create；EventBus 改注入仓储；调用点 await
│   ├── cli.ts                                   # [MODIFY] 三处 Store.open 入口改为 await App.create / await Store.open
│   ├── events/bus.ts                            # [MODIFY] 改用 journal 仓储；emit/latestAt/list 异步
│   ├── api/console-view.ts                      # [MODIFY] 约 12 处 raw SQL 改为仓储异步方法
│   ├── worker/loop.ts, worker/controls.ts       # [MODIFY] transaction 调用 await；rowid 查询改仓储
│   ├── router/tools.ts, execution/runner.ts     # [MODIFY] transaction 与 raw SQL 改 await/仓储
│   ├── ingress/index.ts, session/manager.ts     # [MODIFY] transaction 改 await；保留事件库 node:sqlite 读取
│   ├── watchdog/index.ts, delivery/index.ts     # [MODIFY] transaction 与 raw SQL 改 await/仓储
│   ├── supervisor/index.ts, api/server.ts       # [MODIFY] 健康检查/unknown 查询改仓储
│   ├── channels/adapters/feishu.ts              # [MODIFY] channel_routes 查询改仓储
│   ├── llm/tools-router.ts                      # [MODIFY] inbox 存在性检查改仓储
│   └── index.ts                                 # [MODIFY] 导出调整（Store/类型）
├── config.yaml, config.example.yaml             # [MODIFY] 增加 database 配置示例与说明
├── package.json                                 # [MODIFY] 依赖 prisma；build 前生成两套客户端
└── test/                                        # [MODIFY] harness/fixture-session 及各测试改为 await 初始化与仓储查询
└── ../package.json                              # [MODIFY] files 增加 backend/prisma 与生成客户端；build 编排调整
└── ../scripts/verify-npm-package.mjs            # [MODIFY] 校验迁移与生成客户端入包
```

### 关键代码结构（接口级）

```ts
// backend/src/storage/client.ts —— 双客户端统一契约（示意）
export interface PrismaLikeClient {
  $transaction<T>(fn: (tx: PrismaLikeClient) => Promise<T>): Promise<T>;
  $executeRawUnsafe(query: string, ...values: unknown[]): Promise<number>;
  $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): Promise<T[]>;
  $disconnect(): Promise<void>;
  // 各模型 delegate（workerDefinition / skill / task / thread / ...）由生成客户端结构兼容提供
}
export function currentClient(): PrismaLikeClient; // AsyncLocalStorage：事务内返回 tx，否则返回 root
export async function createClient(cfg: DatabaseConfig): Promise<PrismaLikeClient>; // 字面量路径动态 import 两套生成客户端
```

```ts
// backend/src/config.ts —— 新增配置片段（示意）
database: z.object({
  provider: z.enum(["sqlite", "postgresql"]).default("sqlite"),
  url: z.string().optional(), // 默认由 instance.data_root/state.sqlite 推导
}).prefault({});
// 覆盖：DATABASE_URL -> database.url；OPENSUPERAGENT_DB_PROVIDER -> database.provider
```

## 实施注意

- 严格复用现有 ConfigSchema `.prefault` 与 `loadConfig()` 环境变量覆盖写法，不新增配置框架。
- 异步化按「存储核心 → 仓储 → 入口 → 测试」自底向上推进，每步用 `npm run typecheck` 定位遗漏的 `await`；避免用 `@ts-ignore` 掩盖。
- 迁移双库差异仅在迁移 SQL 中处理，模型层保持单一语义；`prisma migrate dev` 不用于日常开发，文档注明以 `migrate deploy` + 手写迁移为准。
- 生成客户端与 query engine 必须随 npm 包发布，否则安装后启动即失败——打包校验脚本需覆盖此项。
- `session/manager.ts` 的独立事件库保留 `node:sqlite`，不纳入 Store，避免破坏 Pizza 运行时文件格式。

## Agent Extensions

### MCP

- **codegraph**
- 用途：在改写仓储与服务层前，快速定位 `store.db`、`store.transaction`、`EventBus` 的全部符号与调用路径（含 18+ 处 transaction、约 15 处 raw SQL 调用）。
- 预期结果：得到逐文件的调用链清单，确保异步化与仓储化改造无遗漏。

### SubAgent

- **code-explorer**
- 用途：在完成全部改造后做一次 medium 级别的全局审计，检查是否仍有 `node:sqlite`、`prepare(`、`store.db` 残留（事件库文件除外），以及测试覆盖缺口。
- 预期结果：产出残留清单与验证报告，确认主存储层已彻底切换到 Prisma。