---
name: config-works-worker-whitelist
overview: 在 backend/config.yaml 增加 `works` 列表作为 worker 白名单：未配置或列表为空时不启用任何 worker；配置后仅在 Router 提示词、start_task 校验、API/控制台展示和 WorkerLoop 执行中放行列表内 worker。
todos:
  - id: config-schema-and-allowlist
    content: 在 config.ts 增加 works 字段，新建 allowlist 辅助模块，更新两个 config.yaml
    status: completed
  - id: wire-allowlist
    content: 使用 [mcp:codegraph] 核对调用点，将白名单接入 Router、Worker、API 与控制台
    status: completed
    dependencies:
      - config-schema-and-allowlist
  - id: allowlist-tests
    content: 扩展测试 harness，补充 works 解析与白名单行为测试
    status: completed
    dependencies:
      - wire-allowlist
  - id: docs-and-verify
    content: 使用 [subagent:code-explorer] 梳理文档，更新 README 并运行完整测试
    status: completed
    dependencies:
      - allowlist-tests
---

## User Requirements

在 `backend/config.yaml` 增加顶层 `works` 列表，用它作为 worker 白名单：只有列表中声明的 worker 才会被启用，未声明的一律不启动。

## Product Overview

为 OpenSuperAgent 后端增加一个配置驱动的 worker 开关。运营者通过编辑 `works` 列表即可精确控制哪些 worker 定义参与路由与执行，无需改动代码或删除定义文件。

## Core Features

- 配置文件新增顶层 `works` 字符串列表，元素为 worker 定义 id。
- `works` 未配置或为空时，不启用任何 worker。
- `works` 非空时，仅列表内的 worker 可用；列表外定义保持存在但不参与运行。
- Router 的系统提示词只展示白名单内的 worker，避免选中被禁用项。
- `start_task` 校验拒绝白名单外的 definition，即使旧会话仍持有旧提示词也无法启动。
- API 与控制台隐藏白名单外的 worker 定义及其计数。
- WorkerLoop 跳过白名单外 worker 的未完成任务；已有任务保持原状态，不被强制中止。
- 通过增删 `works` 中的 id 即可启用或停用 worker，无需重启以外的额外操作。

## Tech Stack Selection

沿用现有后端栈：TypeScript + Node.js、zod 做配置校验、`yaml` 解析配置、`node:test` 做测试。不引入任何新依赖。

## Implementation Approach

- 在 `ConfigSchema` 增加 `works: z.array(z.string()).default([])`：缺省或空数组表示禁用全部 worker，符合用户明确选择。
- 新建 `backend/src/worker/allowlist.ts` 作为单一口径：内部用 `Set` 构建谓词 `WorkerPredicate`，查询 O(1)；再提供 `filterEnabledDefinitions` 统一过滤定义列表。
- `App` 构造时由 `config.works` 生成一次谓词并注入 RouterTools、RouterLoop、WorkerLoop；App 自身的 API/控制台过滤也复用同一谓词，避免口径漂移。
- 不修改存储层：`CatalogRepo.listActiveDefinitions()` 继续返回所有 active 定义，过滤统一放在 App 边界，沿用 `app.ts:94-98` 对 `sources` 做回调注入的既有模式。
- WorkerLoop 采用“跳过”而非“中止”：非白名单任务不 tick、保持原状态；正在运行的 session 不强制 abort，避免数据丢失与半成品状态。
- `config.yaml` 与 `config.example.yaml` 初始列出全部 10 个 seed worker（backend/coding/data/docs/frontend/ops/qa/research/review/triage），保持现状行为；用户删减即停用。
- 性能与风险：worker 数量 ≤10，过滤为一次线性扫描且每次 pump 只执行一遍，开销可忽略；不改变数据库 schema，向后兼容。

## Implementation Notes

- Router 系统提示词有三处构建路径：`app.ts` 的 `agentFactory` 回调、`app.start()` 打开 router session、`router/loop.ts:tick()`。三处都必须使用过滤后的定义，否则 Router 仍可能选中被禁 worker。
- `start_task` 校验是最后一道闸门：即使提示词被绕过或旧会话缓存了旧提示词，也必须在 `router/tools.ts:startTask()` 拒绝非白名单 definition。
- API/Console 需同步过滤：`/api/definitions`、`/api/system` 中的 `definitions` 计数、`api/console-view.ts` 的 `definitions` 字段。
- `WorkerLoop.tickAll()` 与 `tick(taskId)` 都要加守卫，因为测试与内部代码会直接调用 `tick(taskId)`。
- 启动日志：对 `works` 中不存在于 active 定义的 id 输出一条 warn；不打印敏感信息，避免刷屏。
- 测试基线：`harness.ts:24` 从 `config.example.yaml` 加载配置，因此该文件必须显式列出全部 10 个 worker；使用临时 JSON 配置且不依赖 worker 的测试可保持 `works` 缺省。
- 不采用“仅在 importSeed 时过滤”的弱方案：已有数据库和 `def import` 会绕过，运行时过滤才是正确路径。

## Architecture Design

```mermaid
flowchart LR
  A[config.yaml works] --> B[ConfigSchema / loadConfig]
  B --> C[App: createWorkerAllowlist]
  C --> D[RouterTools.startTask guard]
  C --> E[RouterLoop system prompt filter]
  C --> F[WorkerLoop tickAll / tick filter]
  C --> G[API server + console-view definitions filter]
```

## Directory Structure

本次改动新增 1 个辅助模块与 1 个测试文件，其余均为就地修改。

```
d:/my_git/opensuperagent/
├── backend/
│   ├── config.yaml                       # [MODIFY] 新增顶层 works 列表，初始列出全部 10 个 seed worker id，并注释说明“空列表=禁用全部”。
│   ├── config.example.yaml               # [MODIFY] 同步新增 works 列表与语义注释，保证测试 harness 与拷贝模板的默认行为不变。
│   ├── src/
│   │   ├── config.ts                     # [MODIFY] ConfigSchema 增加 works: z.array(z.string()).default([])；AppConfig 类型自动包含该字段。
│   │   ├── worker/
│   │   │   └── allowlist.ts              # [NEW] 导出 WorkerPredicate、createWorkerAllowlist(works)（Set O(1) 查询）、filterEnabledDefinitions(predicate, defs)（复用过滤逻辑）。
│   │   ├── app.ts                        # [MODIFY] 构造时创建谓词；注入 RouterTools/RouterLoop/WorkerLoop；新增 enabledDefinitions() 与 isWorkerEnabled()；routerSystemPrompt 两处与 start() 改用过滤结果；启动时对未知 id 输出 warn。
│   │   ├── router/
│   │   │   ├── tools.ts                  # [MODIFY] 构造函数增加谓词参数；startTask() 在现有 active 校验处追加白名单校验，拒绝时抛出明确错误。
│   │   │   └── loop.ts                   # [MODIFY] tick() 中 listActiveDefinitions() 后用 filterEnabledDefinitions 过滤，再构建系统提示词。
│   │   ├── worker/
│   │   │   └── loop.ts                   # [MODIFY] 构造函数增加谓词参数；tickAll() 过滤 open tasks，tick() 在取到 task 后按 task.definition.id 守卫并直接返回 false。
│   │   └── api/
│   │       ├── server.ts                 # [MODIFY] /api/definitions 与 /api/system 的 definitions 改用 app.enabledDefinitions()。
│   │       └── console-view.ts           # [MODIFY] definitions 字段改用 app.enabledDefinitions()。
│   └── test/
│       ├── helpers/harness.ts            # [MODIFY] temporaryApp 增加可选 config 变更回调，便于在构造 App 前覆盖 config.works。
│       ├── runtime-config.test.ts        # [MODIFY] 增加 works 缺省为 []、自定义数组解析的断言。
│       └── worker-allowlist.test.ts      # [NEW] 覆盖 works=[] 全部禁用、works=[单个 id] 仅放行该项：提示词、start_task 拒绝、WorkerLoop 跳过、API/console 隐藏。
├── README.md                             # [MODIFY] 补充 works 配置项说明与“空=禁用全部”语义。
└── README.en.md                          # [MODIFY] 同步英文说明。
```

## Key Code Structures

```ts
export type WorkerPredicate = (id: string) => boolean;
export function createWorkerAllowlist(works: readonly string[]): WorkerPredicate;
export function filterEnabledDefinitions(
  predicate: WorkerPredicate,
  definitions: WorkerDefinitionSpec[],
): WorkerDefinitionSpec[];
```

## Agent Extensions

### MCP

- **codegraph**
- Purpose: 在接线前核对 `listActiveDefinitions()`、`startTask`、`workerLoop.tick`、`buildRouterSystemPrompt` 的所有调用点，确保过滤无遗漏。
- Expected outcome: 得到完整的调用点清单与构造点清单，确认 RouterTools/RouterLoop/WorkerLoop 仅由 App 构造。

### SubAgent

- **code-explorer**
- Purpose: 梳理测试与文档中引用 worker 定义列表的位置，定位需调整的 fixture 与说明。
- Expected outcome: 产出需修改的测试文件与 README 段落清单，并确认不破坏 `catalog.test.ts` 的未过滤断言。