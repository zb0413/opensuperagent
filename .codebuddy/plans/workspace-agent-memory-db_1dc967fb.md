---
name: workspace-agent-memory-db
overview: 为 opensuperagent 增加按 workspace 隔离的持久化 Agent 记忆：Agent 可通过工具读写，且每轮自动注入相关记忆；同时覆盖 Pi/Pizza 运行时与 SQLite/PostgreSQL 双 provider 的主 Prisma 数据库。
todos:
  - id: verify-targets
    content: 使用 [subagent:code-explorer] 复核改动点与迁移模式
    status: completed
  - id: agent-memory-schema
    content: 新增 AgentMemory 模型与双 provider 迁移
    status: completed
    dependencies:
      - verify-targets
  - id: memory-repo-service
    content: 实现记忆仓储、工作区键与服务
    status: completed
    dependencies:
      - agent-memory-schema
  - id: runtime-tools
    content: 实现记忆工具并接入 Pi/Pizza
    status: completed
    dependencies:
      - memory-repo-service
  - id: prompt-injection
    content: 实现每轮记忆检索与自动注入
    status: completed
    dependencies:
      - runtime-tools
  - id: tests-validation
    content: 补齐测试并生成客户端验证
    status: completed
    dependencies:
      - agent-memory-schema
      - runtime-tools
      - prompt-injection
---

## 产品概述

为 OpenSuperAgent 增加可跨任务、跨会话复用的 Agent 长期记忆。记忆以工作区为边界，同一工作区下的任务与会话共享；Agent 能显式保存、检索、更新、删除记忆，同时每轮对话自动获得相关记忆上下文。

## 核心功能

- 按工作区隔离记忆，避免不同项目或任务之间互相污染。
- 提供记忆工具：保存或更新记忆、检索记忆、删除记忆。
- 每轮运行前自动检索相关记忆，并以受控长度追加到系统提示词。
- 同时覆盖 Pi 与 Pizza 两种 Agent 运行模式。
- 记忆持久化到项目主数据存储，并兼容当前支持的两种数据库 provider。
- 包含内容长度限制、数量上限、脱敏、基础去重与可观测的写入来源信息。

## Tech Stack Selection

沿用当前后端技术栈：Node.js、TypeScript、Prisma、node:test。数据库继续使用项目现有主库：默认 SQLite 的 `state.sqlite`，以及可选 PostgreSQL。所有 schema 与迁移必须双 provider 同步维护，生成的 Prisma client 通过 `npm run prisma:generate` 更新。

## Implementation Approach

采用“仓储层 + 服务层 + 共享工具层 + 运行时注入层”的分层方式：

- 仓储层只负责 `agent_memories` 表 CRUD，复用现有 `currentClient()` 与 `Store` 注册模式。
- 服务层负责工作区键规范化、保存校验、检索排序、脱敏、注入预算、数量上限与去重。
- 工具层定义 `memory_save`、`memory_recall`、`memory_delete`，复用 Pi/Pizza 已有 tool guard、参数校验与 run 状态检查。
- 运行时注入层在每轮 `prompt()` 时按当前工作区读取记忆，生成受控长度的记忆段落并追加到系统提示词。

关键决策：

- 不把记忆放入每会话 `events.sqlite`，因为用户要求主数据库且需要跨会话共享。
- 不引入向量库或外部检索服务；使用基于标题、内容、关键词、重要度、更新时间的确定性排序，复杂度可控且无新依赖。
- 不修改业务 prompt builder 主体，只在运行时追加记忆段落，降低对现有 router/worker/watchdog 提示词的影响。
- router/watchdog 没有明确 `workspacePath` 时，用 `cwd ?? deps.paths.root` 作为兜底工作区键；worker 优先使用 `task.workspacePath`。

性能与可靠性：

- 查询先按 `workspaceKey` 索引取有界候选集，例如最近或高重要度 200 条，再在内存中排序，避免全表扫描。
- 注入内容限制条数与字符预算，防止提示词膨胀。
- 保存时做内容长度与空值校验，写入前脱敏；注入前再次脱敏。
- 达到工作区记忆上限时，按重要度与更新时间淘汰低价值旧记忆。

## Implementation Notes

- 新增表名为 `agent_memories`，主键使用现有 `newId("mem")` 风格。
- SQLite 与 PostgreSQL 迁移目录均使用 `20260101000010_agent_memory`。
- 工作区键需规范化：使用绝对路径、统一分隔符；Windows 下转小写以匹配文件系统语义。
- 工具的可见范围应跟随现有 `controlTools` 链路，确保 Pi/Pizza、router/worker/watchdog 都能使用。
- 不要记录或打印完整记忆内容；日志只记录记忆数量、工具名、错误摘要。
- 保持向后兼容：没有记忆时不改变原有提示词行为。
- 生成 client 是提交产物，但只通过 `npm run prisma:generate` 更新，不手写生成文件。

## Architecture Design

```mermaid
flowchart LR
  A[用户提示或记忆工具] --> B[AgentMemoryService]
  B --> C[AgentMemoryRepo]
  C --> D[(主数据库 agent_memories)]
  B --> E[记忆提示词段落]
  E --> F[Pi 或 Pizza Agent]
  F --> A
```

数据流：

1. Agent 调用 `memory_save` 或 `memory_delete` 时，工具执行器调用服务层。
2. 服务层校验、脱敏、规范化工作区键后写入主数据库。
3. 每轮运行前，运行时调用服务层检索当前工作区记忆。
4. 服务层生成短记忆段落，Runtime 将其追加到系统提示词。
5. `memory_recall` 工具用于模型主动查询更完整的记忆列表。

## Directory Structure

## Directory Structure Summary

本次变更新增数据库模型、双 provider 迁移、仓储与服务层、共享记忆工具，并把工具与自动注入接入两个 Agent 运行时。

```text
backend/
├── prisma/
│   ├── sqlite/
│   │   ├── schema.prisma
│   │   │   # [MODIFY] 新增 AgentMemory 模型、唯一约束与索引；字段与 PostgreSQL 保持一致。
│   │   └── migrations/
│   │       └── 20260101000010_agent_memory/
│   │           └── migration.sql
│   │               # [NEW] SQLite 建表语句，创建 agent_memories 表与 workspace 相关索引。
│   └── postgresql/
│       ├── schema.prisma
│       │   # [MODIFY] 新增同样的 AgentMemory 模型、唯一约束与索引。
│       └── migrations/
│           └── 20260101000010_agent_memory/
│               └── migration.sql
│                   # [NEW] PostgreSQL 建表语句，遵循现有 TEXT/INTEGER 字段风格。
├── src/
│   ├── generated/
│   │   ├── prisma-sqlite/
│   │   │   # [MODIFY] 由 npm run prisma:generate 重新生成，包含 AgentMemory delegate 与类型。
│   │   └── prisma-postgresql/
│   │       # [MODIFY] 由 npm run prisma:generate 重新生成，确保双 provider 类型一致。
│   ├── storage/
│   │   ├── index.ts
│   │   │   # [MODIFY] 注册 AgentMemoryRepo 为 Store.agentMemories，遵循现有 repo 装配方式。
│   │   └── repos/
│   │       └── agent-memories.ts
│   │           # [NEW] 记忆仓储：upsert、list、recall 候选查询、delete、删除超限旧记录。
│   ├── memory/
│   │   ├── workspace.ts
│   │   │   # [NEW] workspaceKey 规范化，处理绝对路径、分隔符与 Windows 大小写。
│   │   ├── service.ts
│   │   │   # [NEW] 记忆业务服务：校验、脱敏、工作区隔离、排序、预算、上限与提示词段落生成。
│   │   └── tools.ts
│   │       # [NEW] 共享记忆工具 schema 与执行器，供 Pi/Pizza 包装成各自 ToolDefinition。
│   ├── session/
│   │   ├── factory.ts
│   │   │   # [MODIFY] 构造 AgentMemoryService，并传给 Pi/Pizza facade factory。
│   │   ├── pi-agent.ts
│   │   │   # [MODIFY] 注册记忆工具到 controlTools；每轮 prompt 刷新系统提示词时注入记忆段落。
│   │   └── pizza-agent.ts
│   │       # [MODIFY] 注册记忆工具到 customTools；每轮 prompt 设置 facade.systemPrompt 时注入记忆段落。
│   └── ids.ts
│       # [MODIFY] 如现有 newId 支持任意前缀则无需改动；否则扩展 "mem" 前缀支持。
├── test/
│   ├── storage.test.ts
│   │   # [MODIFY] 增加 AgentMemoryRepo CRUD、workspace 隔离、upsert 与删除测试。
│   ├── memory.test.ts
│   │   # [NEW] 测试服务层校验、脱敏、排序、上限、workspaceKey 规范化与提示词预算。
│   ├── pi-runtime.test.ts
│   │   # [MODIFY] 验证 Pi 运行时可调用记忆工具并在后续提示词中自动注入。
│   └── pizza-runtime.test.ts
│       # [MODIFY] 验证 Pizza 运行时可调用记忆工具并在后续提示词中自动注入。
└── package.json
    # [NO CHANGE] prisma:generate 与现有测试脚本已存在，无需修改。
```

## Key Code Structures

```text
interface AgentMemoryRecord {
  id: string
  workspaceKey: string
  key: string
  title: string
  content: string
  source: string
  sessionId: string | null
  runId: string | null
  importance: number
  useCount: number
  lastUsedAt: string | null
  createdAt: string
  updatedAt: string
}
```

```text
interface AgentMemoryService {
  resolveWorkspaceKey(cwd: string | undefined): string
  save(input: SaveMemoryInput): Promise&lt;AgentMemoryRecord&gt;
  recall(input: RecallMemoryInput): Promise&lt;AgentMemoryRecord[]&gt;
  buildPromptBlock(input: RecallMemoryInput): Promise&lt;string&gt;
  remove(input: DeleteMemoryInput): Promise&lt;boolean&gt;
}
```

```text
interface SaveMemoryInput {
  workspaceKey: string
  key?: string
  title?: string
  content: string
  source: string
  sessionId?: string
  runId?: string
  importance?: number
}

interface RecallMemoryInput {
  workspaceKey: string
  query?: string
  limit?: number
  maxChars?: number
}

interface DeleteMemoryInput {
  workspaceKey: string
  id?: string
  key?: string
}
```

## Agent Extensions

### SubAgent

- **code-explorer**
- Purpose: 复核双 provider schema、迁移模式、Store repo 注册方式、Pi/Pizza 工具注册点与每轮提示词刷新点。
- Expected outcome: 输出最终影响文件清单与关键调用链确认，避免遗漏运行时或迁移改动。