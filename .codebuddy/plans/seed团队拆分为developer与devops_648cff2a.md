---
name: seed团队拆分为developer与devops
overview: 将 backend/teams/seed 重命名为 developer 并精简为纯开发团队，同时新建 devops 团队承接发布、监控与运维职责，并同步更新所有代码、测试、脚本与文档中的 teams/seed 引用。
todos:
  - id: rename-developer
    content: 重命名 seed 目录为 developer，改写 team.yml 与 triage.yaml
    status: completed
  - id: prune-developer
    content: 精简 developer 的 definitions 与 skills，保留 CSV 脚本资源
    status: completed
    dependencies:
      - rename-developer
  - id: create-devops
    content: 新建 devops 团队：team.yml、ops/release/monitor/devops-triage 定义与技能
    status: completed
    dependencies:
      - rename-developer
  - id: update-references
    content: 用 [mcp:codegraph] 定位并更新 teams/seed 路径与 worker fixture 引用
    status: completed
    dependencies:
      - rename-developer
      - prune-developer
      - create-devops
  - id: validate-fix
    content: 用 [subagent:code-explorer] 复核残留引用并运行测试修复回归
    status: completed
    dependencies:
      - update-references
---

## 用户需求

将 `backend/teams/seed` 团队更名为 `developer`，使其只负责开发相关任务；把发布与监控能力单独拆分为一个独立团队。

## 产品概述

任务路由体系由原来的单团队承载全部职能，调整为按职责分离的多个团队：`developer` 专注需求落地实现，`devops` 专注发布、监控与运维，`requirements` 继续负责需求分析。路由层按团队描述选择团队，再由团队内的 triage 二次分派到具体 worker。

## 核心功能

- `developer` 团队：负责需求对应的功能开发、bug 修复、测试驱动、git 操作、项目文档维护、任务分解排队；保留 worker：triage、coding、backend、frontend、qa、docs。
- `devops` 团队：迁移原 ops（运行诊断），新增 release（发布）与 monitor（监控告警）worker，并配置独立 triage 负责团队内分派。
- 移除 `developer` 中的 requirements-analysis、research、review、data、ops 职能；相关 worker 不再出现在该团队可用列表。
- 两个新团队均 `active: true`，可被路由层选中并立即使用。
- 同步更新所有引用 `teams/seed` 的测试、脚本、E2E fixture、文档与打包配置，保证构建与测试通过。

## 技术栈

沿用现有技术栈：TypeScript 后端 + YAML 团队包（team.yml / config.yml + definitions/*.yaml + skills/*）。不引入新依赖。团队加载由 `backend/src/team/loader.ts` 完成，worker 定义由 `importSeed` 导入 catalog。

## 实现方案

采用“目录重命名 + YAML 配置重写 + 新建团队包 + 全量引用迁移”的策略。团队 composition 通过 `team.yml` 的 `workers` 列表表达（即运行时 allowlist），因此用户要求的“移除/保留 worker”以 `team.yml` 为准；同时物理删除确认退役的 definition 文件，保持包内整洁。

### 关键决策与依据

1. **devops 的 triage 必须使用独立 id（如 `devops-triage`）**：`handoff` 通过 `targetDefinition` 这一全局 id 在 catalog 中查找定义（`backend/src/handoff/index.ts:96`），跨团队重复 id 会冲突。参考 `requirements` 团队用 `requirements-triage` 避开 `triage` 的做法。loader 强制 `triage ∈ workers`（`loader.ts:61`），故 devops 必须有自己的 triage。
2. **两个团队均 active:true**：`backend/src/config.ts:407` 从 `teams_dir` 加载 active 团队；多团队时路由 LLM 依据团队 id/description 选择团队（`backend/src/router/prompts.ts:16`），单团队时走直通优化（`router/loop.ts:146`）。三团队（requirements/developer/devops）并存是受支持路径。
3. **保留 data-quality 技能作为独立 CSV 脚本**：`backend/test/catalog.test.ts:93` 与 `backend/scripts/verify-catalog-live.ts:41,157` 直接执行 `skills/data-quality/scripts/profile_csv.py`。技能与 worker 定义在 catalog 中相互独立，保留该技能目录（仅更新路径）即可避免破坏脚本测试，无需重写测试逻辑。
4. **ops.yaml 迁移到 devops**：作为“发布/监控/运维”职责的一部分整体搬迁，并复用其 `incident-diagnosis`、`performance-profiling`、`source-evidence` 技能；`source-evidence` 同时被 developer 的 docs worker 使用，需在两个包中各保留一份。
5. **release/monitor 技能参考已有实践**：以 `backend/seed_ssf/skills/release-archivist/SKILL.md`（最终验证、通过/接受风险、授权合并归档）为蓝本新建发布技能；监控技能覆盖健康状态、指标、告警与只读诊断，明确未授权不重启/部署。

### 性能与可靠性

此变更以配置与文件组织为主，无运行时热路径开销。风险集中在引用一致性：`importSeed(packRoot)` 扫描整个 definitions/skills 目录且不受 team.yml 约束，测试按路径导入团队包（如 `temporaryApp` 中 `importSeed(resolve("teams/developer"))`），因此任何路径遗漏都会导致 catalog 缺定义。通过统一批量替换 + 最终全局扫描规避。

### 避免技术债

复用现有团队包范式（参考 `requirements` 与 `seed_ssf`），不新增加载机制；不改动 loader 与路由源码逻辑，仅在 `loader.ts:70` 修正过时注释。

## 实现说明

- 重写 `developer/definitions/triage.yaml`：团队名由 seed 改为 developer；worker 对照表只保留 triage/coding/backend/frontend/qa/docs；删除需求/调研/评审/数据/运维阶段，改为“实现 → 测试，docs 可贯穿”；保留 `autoDispatch`、`relationKind`、`Continuation relay`、`_submit_result` handoff 格式规则；需求由独立 requirements 团队提供，developer 假定输入为已确认需求。
- 迁移被退役定义引用的测试：`backend/test/worker-tools-runtime.test.ts:113`、`handoff-service.test.ts`、`flow.test.ts`、`tasks-api.test.ts` 中的 `research`/`requirements-analysis` 需替换为仍在开发组的定义（如 `coding`/`docs`）；`backend/test/helpers/harness.ts:42` 的 `FIXTURE_WORKS` 更新为 developer 的 6 个 worker（必要时并入 devops worker 供 handoff 测试使用）。
- `e2e/fixtures.ts:97` mock team id 改为 `developer`，`e2e/workers.spec.ts:25,27` 断言按新 fixture 调整。
- `backend/test/yaml-seed.test.ts:113,156` 的临时目录 `seed` 与 `backend/test/config.test.ts` 的 `modelSeedFromConfig` 与本团队无关，保持不变。
- 日志/安全：定义提示词继续保留“未授权不部署、不改权限、不跑外部压测”等约束，不新增秘密或 PII 日志。

## 架构设计

```mermaid
flowchart TD
  U[用户输入] --> R[Router: 按团队描述选团队]
  R -->|team=developer| DT[developer triage]
  R -->|team=devops| VT[devops-triage]
  R -->|team=requirements| RT[requirements-triage]
  DT --> C[coding] --> B[backend]
  DT --> F[frontend]
  DT --> Q[qa]
  DT --> D[docs]
  VT --> O[ops]
  VT --> REL[release]
  VT --> MON[monitor]
```

## 目录结构

```
backend/teams/
├── developer/                          # [RENAME] 由 seed 重命名
│   ├── team.yml                        # [MODIFY] id=developer, active=true, triage=triage, workers=[backend,coding,docs,frontend,qa,triage]
│   ├── definitions/
│   │   ├── triage.yaml                 # [MODIFY] 改为 developer 团队、仅 6 个 dev worker 路由、去掉需求/调研/评审/数据/运维阶段
│   │   ├── coding.yaml                 # [KEEP] 保留 git-workflow/test-driven-fix/development-task-breakdown
│   │   ├── backend.yaml                # [KEEP]
│   │   ├── frontend.yaml               # [KEEP]
│   │   ├── qa.yaml                      # [KEEP]
│   │   ├── docs.yaml                    # [KEEP] 依赖 source-evidence
│   │   ├── ops.yaml                     # [MOVE] 迁至 devops/definitions/
│   │   ├── data.yaml                    # [DELETE] 退役
│   │   ├── requirements-analysis.yaml   # [DELETE] 退役
│   │   ├── research.yaml                # [DELETE] 退役
│   │   └── review.yaml                  # [DELETE] 退役
│   └── skills/                          # [PRUNE] 保留 api-contract, code-review-checklist, development-task-breakdown, frontend-accessibility, git-workflow, regression-testing, technical-writing, test-driven-fix, source-evidence, data-quality(仅作 CSV 脚本资源)
├── devops/                             # [NEW] 发布/监控/运维团队
│   ├── team.yml                        # [NEW] id=devops, active=true, triage=devops-triage, workers=[devops-triage,ops,release,monitor]
│   ├── definitions/
│   │   ├── devops-triage.yaml          # [NEW] 参考 requirements-triage，路由到 ops/release/monitor，独立 id 避免全局冲突
│   │   ├── ops.yaml                    # [NEW/MOVE] 由 seed 迁移，保留只读诊断约束
│   │   ├── release.yaml                # [NEW] 发布 worker：发布前验证、版本归档、授权合并，技能 release-checklist/source-evidence
│   │   └── monitor.yaml                # [NEW] 监控 worker：健康状态/指标/告警，技能 monitoring-alert/incident-diagnosis/source-evidence
│   └── skills/
│       ├── incident-diagnosis/         # [MOVE] 由 developer/skills 迁入
│       ├── performance-profiling/      # [MOVE] 由 developer/skills 迁入
│       ├── source-evidence/            # [COPY] 两团队共用
│       ├── release-checklist/          # [NEW] 参考 release-archivist
│       └── monitoring-alert/           # [NEW] 监控与告警
├── backend/test/                       # [MODIFY] 批量替换 teams/seed→teams/developer
│   ├── tasks-api.test.ts, self-check.test.ts, model-routing.test.ts, goal-workspace.test.ts, console-view.test.ts, storage.test.ts
│   ├── catalog.test.ts                 # [MODIFY] profile_csv.py 路径改为 teams/developer/skills/data-quality/...
│   ├── worker-tools-runtime.test.ts    # [MODIFY] research → 在用定义
│   ├── handoff-service.test.ts, flow.test.ts  # [MODIFY] requirements-analysis/research → 在用定义
│   └── helpers/{pizza,pi,harness}.ts   # [MODIFY] 导入路径与 FIXTURE_WORKS
├── backend/scripts/verify-native-live.ts, verify-catalog-live.ts   # [MODIFY] seed 路径
├── backend/src/team/loader.ts          # [MODIFY] 第70行过时注释，seed → developer/devops
├── e2e/fixtures.ts, e2e/workers.spec.ts # [MODIFY] mock team id 与 worker 卡片断言
├── README.md, README.en.md             # [MODIFY] 团队包链接改为 backend/teams/developer 与 devops
├── package.json                        # [MODIFY] files 中 backend/seed → backend/teams
└── 核心组件架构图.md, 软件开发流程时序图.md  # [MODIFY] 团队命名与运维/发布流程描述
```

## Agent Extensions

### SubAgent

- **code-explorer**
- Purpose: 在迁移后对 `d:\my_git\opensuperagent` 做一次全局扫描，确认无残留的 `teams/seed`、`id: seed`、旧 worker 引用。
- Expected outcome: 输出剩余引用清单（文件+行号）或确认清零，作为验收依据。

### MCP

- **codegraph**
- Purpose: 在批量替换前对 `teams/seed`、`FIXTURE_WORKS`、退役 worker id 做影响面定位，确保无遗漏调用点。
- Expected outcome: 给出需修改的精确文件与符号位置清单，指导批量更新。