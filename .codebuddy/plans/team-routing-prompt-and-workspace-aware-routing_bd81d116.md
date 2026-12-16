---
name: team-routing-prompt-and-workspace-aware-routing
overview: 为三个团队配置新增 routingPrompt 字段（保留 description 仅展示），并让 Router 在创建 Task 前读取用户 workingDir（缺省回退到 task 默认工作目录）的文件清单与关键文档，结合各团队 routingPrompt 由 LLM 判断接收标准后分派；新目标默认先到 requirements，确认后再人工转 developer。
todos:
  - id: team-schema-and-configs
    content: 用 [mcp:codegraph] 梳理影响面后新增 routingPrompt 字段与 loader 回退，并更新三个团队配置
    status: completed
  - id: workingdir-passthrough
    content: 从 API 到 trigger payload 再到 Task 创建端到端透传 workingDir
    status: completed
  - id: workspace-context-builder
    content: 新增 workspace 证据构建器并接入 RouterLoop 富集与 batch 渲染
    status: completed
    dependencies:
      - workingdir-passthrough
  - id: router-prompt-rules
    content: 改用 routingPrompt 展示接收标准并强化需求优先与 handoff 保护规则
    status: completed
    dependencies:
      - team-schema-and-configs
      - workspace-context-builder
  - id: tests-and-fixtures
    content: 更新测试与夹具覆盖新字段、目录透传和证据注入行为
    status: completed
    dependencies:
      - team-schema-and-configs
      - workingdir-passthrough
      - router-prompt-rules
  - id: verify-impact
    content: 用 [subagent:code-explorer] 只读核验路由链路完整性与回归风险
    status: completed
    dependencies:
      - tests-and-fixtures
---

## User Requirements

- 在 `devops` / `requirements` / `developer` 三个团队配置中新增 `routingPrompt` 字段（保留 `description` 仅作展示），用于描述各团队接收任务的证据标准。
- Router 在创建 Task 前读取 workspace 文件（优先用户填写的 workingDir，未填写则回退到 task 默认工作目录），把文件清单与关键文档内容注入路由提示，由 LLM 结合各团队 `routingPrompt` 判断分派到符合接收标准的团队。
- 目标：用户创建 goal 时能明确分配到哪个 team，避免资料不充分就开工；新目标先到 requirements，人工确认后再转 developer。

## Product Overview

为路由层增加"团队接收标准提示词 + workspace 证据感知"能力：新请求先收集工作区证据，再由 Router LLM 按团队准入条件分派，确保"paddlex 实现一个图片分类系统"这类模糊目标先进入需求澄清，而非直接编码。

## Core Features

- 团队 `routingPrompt`：新增字段并与 `description` 并存，缺失时兼容回退到 `description`。
- Workspace 证据注入：读取用户目录或默认工作区，生成受限的文件清单与关键文档片段并入 prompt。
- 需求优先分派：无已确认需求文档时必须选 requirements，禁止直接选 developer 编码；handoff 保持显式目标不重路由。
- workingDir 端到端透传：API 校验后写入 trigger payload，并随 `start_task` 落到 Task 工作区。
- 向后兼容：旧团队包、夹具与单团队快速分派路径不受破坏。

## Tech Stack Selection

- 沿用现有后端：Node.js + TypeScript（ESM，`*.js` 导入后缀），`yaml` 解析团队配置，配置层已有 Zod 校验，`node:test` 编写测试。
- 不引入新依赖；workspace 扫描使用 `node:fs`，路径安全复用 `backend/src/api/workspace-view.ts` 中的 `resolveWorkspaceFilePath` 思路。

## Implementation Approach

策略：把需求拆成"配置字段 → 目录透传 → 证据构建 → 提示词判断 → Task 创建"五段，分别落在既有边界内，避免改动 worker 执行与 handoff 机制。

高层流程：

1. 团队配置新增 `routingPrompt`，`TeamSpec` 类型与 loader 同步；loader 在该字段缺失时回退 `description`，保证旧包与夹具仍可加载。
2. `POST /api/tasks` 校验 `workingDir` 后，经 `submitConsole` → `ConsoleChannelIngress.submit` 写入 payload blob；RouterTools 从 payload 读取该值并在 `start_task` 时传给 `createTaskForTrigger`，使 goal 真正在用户目录的 worktree 中执行。
3. `RouterLoop.tick()` 的 `beginRun` 富集阶段，为每个输入构建 workspace 证据块（优先 payload.workingDir，否则 `{data_root}/workspaces` 根目录），随 `formatRouterBatch` 渲染到批次提示。
4. `buildRouterSystemPrompt` 用 `routingPrompt` 展示团队接收标准；`ROUTER_SYSTEM_PROMPT` 强化规则：先读证据、无确认需求先走 requirements、禁止直接派 developer 编码、handoff 按显式 definition。
5. 由 Router LLM 自行判断团队，后端不做硬门槛判定，符合用户选择。

关键决策与取舍：

- **新旧字段并存**：`description` 保持 console 展示兼容，`routingPrompt` 专用于路由，避免破坏 `console-view.ts` 与第三方团队包。
- **路由期无 taskId**：所谓"task 默认 workingDir"在路由阶段落为 `DataPaths.workspaces` 根目录（含最近活跃 task 子目录，限量扫描），避免依赖尚未创建的 Task。
- **证据有界**：限制扫描深度、文件数、单文件大小并只读取文档/文本扩展名，跳过 `.git`、`node_modules`，防止大仓库拖慢路由或撑爆上下文。
- **不改 handoff**：`dispatchAutomaticHandoffs` 与显式 definition 路径完全不读取 workspace，保持血缘与去重的确定性。

```mermaid
flowchart TD
  A[POST /api/tasks 带 workingDir] --> B[submitConsole 写入 trigger payload]
  B --> C[RouterLoop tick 读取 payload]
  C --> D{用户填写 workingDir?}
  D -- 是 --> E[读取用户指定目录]
  D -- 否 --> F[读取默认工作区根目录]
  E --> G[构建 workspace 证据: 文件清单 + 关键文档]
  F --> G
  G --> H[注入 Router prompt + 各团队 routingPrompt]
  H --> I{LLM 按接收标准选团队}
  I -- 资料不足 --> J[requirements triage]
  I -- 需求已确认 --> K[developer triage]
  I -- 发布运维 --> L[devops triage]
  J --> M[start_task 透传 workingDir]
  K --> M
  L --> M
  M --> N[Task 在选定工作区执行]
```

Performance & Reliability：证据构建复杂度 O(扫描文件数)，单次 tick 内目录扫描结果可复用；只读取少量关键文档片段，异常目录（权限/不存在）静默降级为空证据，不影响路由主流程。

## Implementation Notes

- **复用既有模式**：`RouterLoop` 构造函数已接收 `paths?: DataPaths`，证据构建器直接使用，无需新增构造参数；`RouterTools.startTask` 已读取 primary payload（tools.ts:123），就地提取 `workingDir` 传入 `createTaskRecord`。
- **注入点精确**：提示词改造集中在 `prompts.ts:16`（规则）、`prompts.ts:26-31`（团队行）、`prompts.ts:39-75`（批次渲染）；富集点在 `loop.ts:78-113`。
- **日志与脱敏**：沿用 `getRedactor()` 与事件流，仅记录证据摘要（文件数/截断标志），禁止把完整文档内容写入日志或事件。
- **向后兼容**：`routingPrompt` 可选且回退 `description`；`tasks-api.test.ts` 中"只校验不绑定 workingDir"的旧断言需更新为"校验并透传"，其余 API 契约不变。
- **爆炸半径**：不修改 worker 定义 YAML、不改 catalog/skills 导入、不改 Prisma schema；单团队 `forwardToTeamTriage` 仍走原确定性路径。

## Architecture Design

- 新增 `backend/src/router/workspace-context.ts` 作为 workspace 证据的单一入口，被 `RouterLoop` 调用，输出结构化证据块。
- 配置流：`config.yml` → `team/loader.ts` → `TeamSpec.routingPrompt` → `buildRouterSystemPrompt`。
- 数据流：`POST /api/tasks` → payload blob → `RouterLoop` 富集 → Router LLM → `start_task({ team })` → `createTaskForTrigger({ workingDir })`。

## Directory Structure

```
d:/my_git/opensuperagent/
├── backend/
│   ├── teams/
│   │   ├── devops/config.yml       # [MODIFY] 保留 description，新增 routingPrompt：发布/监控/故障运维的接收证据与触发条件
│   │   ├── requirements/config.yml # [MODIFY] 新增 routingPrompt：新目标与未确认需求先进入本团队，无确认文档即接收
│   │   └── developer/config.yml    # [MODIFY] 新增 routingPrompt：仅在需求已确认且具备可观察验收标准时接收
│   ├── src/
│   │   ├── types.ts                # [MODIFY] TeamSpec 增加可选 routingPrompt 字段（展示用 description 保留）
│   │   ├── team/loader.ts          # [MODIFY] 解析 routingPrompt，缺失或空白时回退 description，保持旧包兼容
│   │   ├── api/server.ts           # [MODIFY] POST /api/tasks 校验 workingDir 后随 submitConsole 透传
│   │   ├── app.ts                  # [MODIFY] submitConsole 签名与转发新增 workingDir
│   │   ├── channels/console.ts     # [MODIFY] 把 workingDir 写入 trigger payload
│   │   ├── router/workspace-context.ts # [NEW] 有界扫描目录，生成文件清单与关键文档片段，含路径穿越防护
│   │   ├── router/prompts.ts       # [MODIFY] 团队行改用 routingPrompt；批次渲染 workspace 证据；强化需求优先规则
│   │   ├── router/loop.ts          # [MODIFY] beginRun 富集中调用证据构建器并附带到 batch items
│   │   ├── router/tools.ts         # [MODIFY] start_task 从 payload 提取 workingDir 并传给 Task 创建
│   │   ├── router/index.ts         # [MODIFY 可选] 导出新增的证据构建器类型与函数
│   │   └── api/console-view.ts     # [MODIFY 可选] 团队视图在保留 description 的同时暴露 routingPrompt
│   └── test/
│       ├── team-loader.test.ts     # [MODIFY] 覆盖 routingPrompt 解析、缺失回退与非字符串报错
│       ├── helpers/harness.ts      # [MODIFY] fixtureTeam 补齐 routingPrompt 字段
│       ├── tasks-api.test.ts       # [MODIFY] 更新 workingDir 校验并透传到 trigger 与 Task 的断言
│       ├── router-triage.test.ts   # [MODIFY 可选] 验证 handoff 路径不被 workspace 证据重路由
│       └── router-workspace-context.test.ts # [NEW] 用户目录优先、默认回退、截断与路径穿越防护、prompt 渲染
└── e2e/
    └── fixtures.ts                 # [MODIFY] team fixture 增加 routingPrompt，保持 UI 快照稳定
```

## Key Code Structures

```ts
export interface TeamSpec {
  id: string;
  /** 展示用途，保持不变。 */
  description: string;
  /** 路由判断用途；loader 在缺失时回退到 description。 */
  routingPrompt?: string;
  triage: string;
  workers: string[];
  active?: boolean;
  remoteSkills?: RemoteSkillSpec[];
  root?: string;
}
```

```ts
export interface WorkspaceEvidence {
  root: string;
  source: "user" | "default";
  files: string[];
  keyDocuments: Array<{ path: string; content: string }>;
  truncated: boolean;
}

export function buildWorkspaceEvidence(
  paths: DataPaths,
  workingDir?: string | null,
): WorkspaceEvidence;
```

## Agent Extensions

### MCP

- **codegraph**
- Purpose: 实现前用 `codegraph_explore` 梳理 `TeamSpec`、`parseTeamFile`、`RouterLoop.tick`、`RouterTools.startTask`、`submitConsole` 与 `workingDir` 透传链路的全部消费者。
- Expected outcome: 得到精确的文件与符号影响面清单，确认 loader、prompt、API、Task 创建与测试无遗漏。

### SubAgent

- **code-explorer**
- Purpose: 实现后做只读核验，确认 trigger payload → workspace 证据 → Router prompt → `start_task` → Task 工作区的链路完整，且 handoff 不重路由。
- Expected outcome: 输出覆盖与遗漏报告，确认没有绕过需求优先规则或 `routingPrompt` 的入口。