---
name: two-level-routing-team-triage
overview: 将现有单层 Router + 全局 worker 池 + 硬编码 triage 前置转发，改造为二级路由：核心 Router 按 team 的 id+description 选 team 并转发到该 team 的 triage，triage 再按 team.workers 二次分发到执行 worker；配置从 seed/works 迁移到 teams_dir + 每个 pack 的 team.yml。
todos:
  - id: verify-insertion-points
    content: 使用 [subagent:code-explorer] 和 [mcp:codegraph] 复核 seed/works 与 triage 全部引用点
    status: completed
  - id: team-config-and-loader
    content: 新增 team.yml、TeamSpec、team 加载器并改造 config/cli 配置入口
    status: completed
    dependencies:
      - verify-insertion-points
  - id: router-prompt-and-allowlist
    content: 改为 team 提示词与 team workers allowlist，扩展 start_task 的 team 参数
    status: completed
    dependencies:
      - team-config-and-loader
  - id: router-two-level-forward
    content: 改造 RouterLoop 为 team→triage 二级转发并保留 handoff 直达派发
    status: completed
    dependencies:
      - team-config-and-loader
      - router-prompt-and-allowlist
  - id: update-tests
    content: 迁移测试夹具与断言到 team 语义并新增 team-loader 测试
    status: completed
    dependencies:
      - router-prompt-and-allowlist
      - router-two-level-forward
  - id: verify-no-regression
    content: 运行类型检查和相关单测，修复回归并确认旧配置引用清零
    status: completed
    dependencies:
      - update-tests
---

## 用户需求

把当前单层路由改成二级转发：核心 Router 先定位到 team，再由 team 中的 triage 分诊到执行 worker。将 `config.yaml:123-127` 的 `seed` 段改为定义 `teams_dir`，每个 team 目录提供一个 `team.yml`，包含 `id`、`description`、`triage`、`workers`。将 `config.yaml:134-144` 的 `works` 白名单迁入各 `team.yml` 的 `workers`。核心 Router 的系统提示词按 team 的 `id+description` 描述可选 team，选出合适 team 后交给该 team 的 triage 做二次分发。

## 已确认范围

- 目录复用现有 pack 结构：`teams/<team-id>/team.yml` 与 `definitions/`、`skills/` 同级；配置只保留 `teams_dir: teams`。
- seed_ssf 的 10 个 worker（含 triage）全部放入同一个 `team.yml` 的 `workers`，`triage` 字段单独指向 triage worker；先搭好二级路由框架，暂不按多 team 拆分。
- 完全移除旧 `seed.workers_dir`、`seed.skills_dir`、`works` 配置及对应环境变量，不保留兼容回退；同步更新示例配置、测试与说明。

## 核心功能

- 启动时按 `teams_dir` 加载各 team 的 `team.yml`，导入该 pack 的 worker 定义与技能，形成 team 注册表。
- 核心 Router 依据 team 的 `id+description` 选择 team，并把新输入交给该 team 的 triage；triage 仅在该 team 的 `workers` 范围内分诊。
- 保留显式 handoff 的直达派发、血缘、幂等与 `autoDispatch` 行为。
- 界面不变，变化体现在路由链路与配置结构上。

## Tech Stack Selection

- 现有 Node.js + TypeScript ESM 后端，Zod 配置校验，YAML 配置与 `team.yml`，SQLite catalog 存储 worker 定义与技能，Vitest 单测。
- 沿用现有 `yaml`、`catalog/import.ts`、`worker/allowlist.ts`、`EventBus`、`RouterTools.startTask`、`HandoffService`，不引入新框架或新运行时依赖。

## Implementation Approach

新增 team 配置模型与加载器，把 team 注册表挂到 `AppConfig` 上，使所有既有调用点通过同一个 config 对象拿到 team 信息；移除 `works` 后由所有 team 的 `workers` 并集派生原 allowlist，保证 `RouterTools`、`HandoffService`、`RouterLoop`、`WorkerLoop` 的既有校验路径不变。

Router 改造分两条路径：只有一个 team 时，`RouterLoop` 确定性把新输入转发到该 team 的 triage，保持当前高可靠行为；多个 team 时由核心 Router LLM 根据提示词中的 team `id+description` 选择 team，并通过 `start_task` 的 `team` 参数启动该 team 的 triage。`startTask` 在 triage 任务上注入 team 成员列表快照，使 triage 二次分发只在本 team 的 `workers` 内选择，避免硬编码 worker 列表。显式 `source=handoff` + `autoDispatch` 仍走既有直达目标 worker 的确定性派发，不改血缘与幂等键。

**关键决策**：把 team 解析结果放进 `AppConfig` 而不是新增数据库表或独立服务对象，避免重复加载和大规模接线改动；`start_task` 的 `team` 设为可选参数，保持工具向后兼容，同时对单 team 场景保留确定性前置转发。性能上 team 解析只在启动/配置加载时执行，复杂度 O(team 数 × worker 数)，请求路径无额外文件 I/O；prompt 体积 O(team 数 + team worker 数)，单 team 场景开销可忽略。

## Implementation Notes

- `backend/src/app.ts:135` 的 `createWorkerAllowlist(config.works)` 改为由 team workers 并集构造；移除 `config.works` 与 `config.seed` 的所有直接引用，避免类型检查遗留。
- `backend/src/router/prompts.ts:16` 的硬编码 legacy worker 列表必须删除，改为按 team 的 `id+description+triage` 生成提示词，并说明 `start_task` 的 `team` 用法。
- `backend/src/router/loop.ts:16` 的 `TRIAGE_DEFINITION_ID` 硬编码替换为按 team 解析 triage；`forwardToTriage` 重命名为 team 语义，保留 thread 分组、跳过 handoff、`router.triage_forwarded` 事件与幂等。
- `backend/src/config.ts:282-285,329-334` 的 seed 路径展开和 `OPENSUPERAGENT_WORKERS_DIR`/`OPENSUPERAGENT_SKILLS_DIR` 覆盖改为 `teams_dir` 与 `OPENSUPERAGENT_TEAMS_DIR`；`cli.ts:85-91` 的路径解析改为遍历 team pack 调用 `importSeed`。
- `team.yml` 缺字段、`triage` 不在 `workers`、引用的 definition 不存在时需要在加载阶段报出明确错误；无 `team.yml` 的 legacy pack（如 `backend/teams/seed/`）跳过，不阻断启动。
- 日志与事件只记录 team id、triage id、目标 worker id 和原因，不输出完整 payload；不改动无关的 goal workspace、delivery、console 逻辑。

## Architecture Design

```mermaid
flowchart TD
  C[config.yaml teams_dir] --> L[team loader 读取 team.yml]
  L --> A[AppConfig.teams]
  A --> P[Router 提示词按 team id+description 列队]
  A --> W[team workers 并集派生 allowlist]
  A --> R[RouterLoop]
  R -->|单 team| T[team triage worker]
  R -->|多 team| P
  P -->|start_task team+triage| T
  T -->|handoff autoDispatch| H[HandoffService]
  H --> Q[router inbox]
  Q --> R
  H --> E[team worker 执行]
```

## Directory Structure Summary

改动集中在配置层、team 加载层、Router 路由层与相关测试；seed_ssf 新增一个 `team.yml`，不改动现有 worker 定义内容。

```
d:/my_git/opensuperagent/backend/
├── config.yaml                         # [MODIFY] 删除 seed/works 段，改为 teams_dir: teams，更新注释。
├── config.example.yaml                 # [MODIFY] 同步示例配置与环境变量说明。
├── teams/
│   └── seed_ssf/
│       └── team.yml                    # [NEW] id、description、triage=triage、workers 列出 seed_ssf 全部 10 个 worker。
├── src/
│   ├── config.ts                       # [MODIFY] ConfigSchema 删除 seed/works，新增 teams_dir 与 teams；改环境变量展开与覆盖。
│   ├── types.ts                        # [MODIFY] 新增 TeamSpec 类型及 AppConfig 中的 teams 字段。
│   ├── team/
│   │   ├── index.ts                    # [NEW] 导出 team 加载函数的 barrel，与 router/catalog 模块风格一致。
│   │   └── loader.ts                   # [NEW] 扫描 teams_dir 子目录，解析并校验 team.yml，加载 definition/skill 路径，返回 TeamSpec 列表。
│   ├── cli.ts                          # [MODIFY] seedImportLocations 改为 teamImportLocations，init/serve 按 team pack 导入。
│   ├── worker/
│   │   └── allowlist.ts                # [MODIFY] 新增按 team workers 并集生成谓词的辅助函数，保留原函数供单测使用。
│   ├── app.ts                          # [MODIFY] workerAllowed 改为 team 派生；传递 teams 给 RouterTools/RouterLoop/HandoffService/提示词构造器。
│   ├── router/
│   │   ├── loop.ts                     # [MODIFY] 移除硬编码 triage id，改成 team→triage 转发；单 team 确定性、多 team 走 LLM 选择。
│   │   ├── prompts.ts                  # [MODIFY] 删除硬编码 worker 列表，按 team id+description 生成提示词并说明 team 参数。
│   │   └── tools.ts                    # [MODIFY] startTask 接收可选 team，默认 triage，并在 triage 任务定义快照注入 team 成员列表。
│   ├── llm/
│   │   └── tools-router.ts             # [MODIFY] start_task schema 新增可选 team 参数及说明。
│   └── handoff/
│       └── index.ts                    # [MODIFY] 目标 worker 校验改用 team 派生的 allowlist，保留 lineage/幂等。
└── test/
    ├── team-loader.test.ts             # [NEW] 覆盖 team.yml 解析、缺字段、triage 不在 workers、缺 team.yml 跳过。
    ├── helpers/harness.ts              # [MODIFY] fixture 改用 teams 字段，不再过滤 works/triage。
    ├── router-triage.test.ts           # [MODIFY] 5 个场景改为 team→triage 语义，覆盖单/多 team 路径。
    ├── config.test.ts                  # [MODIFY] seed 目录默认值与环境变量覆盖改为 teams_dir/OPENSUPERAGENT_TEAMS_DIR。
    ├── worker-allowlist.test.ts        # [MODIFY] 断言可见 worker 来自 team workers 并集。
    ├── yaml-seed.test.ts               # [MODIFY] 适配按 team pack 导入定义与技能。
    ├── catalog.test.ts                 # [MODIFY] 适配新的导入入口与 enable 范围。
    ├── handoff-service.test.ts         # [MODIFY] reassign 用例改用 team allowlist，保留 220-294 的血缘断言。
    ├── router-trace.test.ts            # [MODIFY] 更新 start_task 工具参数断言，包含可选 team。
    ├── flow.test.ts                    # [MODIFY] 端到端 handoff/路由断言改为 team 语义。
    └── tasks-api.test.ts               # [MODIFY] API 创建任务的 allowlist 来源改为 team workers。
```

## Key Code Structures

```ts
export interface TeamSpec {
  id: string;
  description: string;
  triage: string;
  workers: string[];
  /** 由加载器填入的 team pack 绝对路径，不写入 team.yml。 */
  root?: string;
}
```

```ts
export function loadTeams(teamsRoot: string): TeamSpec[];
```

## Agent Extensions

### SubAgent

- **code-explorer**
- Purpose: 在改动前复核 `config.works`、`config.seed`、`buildRouterSystemPrompt`、`TRIAGE_DEFINITION_ID`、`startTask` 的全部调用点与测试夹具，产出逐文件修改清单。
- Expected outcome: 得到已核验的插入点清单，确认没有遗漏的 allowlist 或提示词引用点。

### MCP

- **codegraph**
- Purpose: 追踪 `AppConfig`、`WorkerPredicate`、`TeamSpec`、`start_task` schema 的符号引用与实现关系，验证改动影响面。
- Expected outcome: 确认所有受影响模块与类型签名，避免残留旧 `seed`/`works` 字段引用。