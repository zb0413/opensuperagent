---
name: subtasks-share-main-workspace
overview: 让 new goal 创建的任务作为主任务（默认工作区 <dataRoot>/workspaces/<taskId>，可由用户输入 workingDir 覆盖），后续 handoff 派生的任务作为子任务复用主任务的工作区，而不是各自新建默认工作区。
todos:
  - id: relax-inherit
    content: 修改 goal-workspace.ts 的 inherit()，使默认模式子任务继承主任务工作区并更新注释
    status: completed
  - id: add-tests
    content: 在 goal-workspace.test.ts 增加默认模式继承、多级链共享与统一结算的测试
    status: completed
    dependencies:
      - relax-inherit
  - id: verify-no-regression
    content: 运行后端相关测试，确认工作树继承与 finalize 行为无回归
    status: completed
    dependencies:
      - add-tests
---

## 产品概述

调整任务工作区的归属规则，使一次 new goal 对应一个"主任务"，后续派生任务作为"子任务"复用主任务的工作区，保证同一目标链上的所有任务在同一目录内协作。

## 核心特性

- new goal 创建的任务作为主任务：默认工作区为 `workspaces/taskId`，也可由用户在新建目标时指定工作目录。
- 派生的任务（handoff / reassign / continue）作为子任务：无论主任务使用默认工作区还是用户指定目录，子任务都使用主任务的同一个工作区，不再各自新建独立工作区。
- 同一目标链共享工作区后，结果提交与合并仍按整条链统一结算，避免重复提交或遗漏。
- 无用户指定目录的默认模式与已有用户指定目录的工作树模式行为保持一致；主任务与非派生任务行为不变。

##  Tech Stack 选择

沿用现有工程，不引入新依赖：

- 后端 Node.js + TypeScript，测试框架 `node:test` + `node:assert/strict`。
- 存储 Prisma + SQLite，任务 lineage 字段已建模，无需改表。
- 工作区由 `DataPaths.workspace(taskId)` 与 `GoalWorkspaceService` 基于 git 管理。
- 前端 React：本需求无需改动（子任务展示的工作区路径会自然与主任务一致）。

## 实现方案

核心思路：把"工作区继承"从仅支持工作树模式，扩展为同时支持默认模式，并让子任务优先继承链根（主任务）的工作区元数据。

关键决策与理由：

1. 修改 `backend/src/execution/goal-workspace.ts` 的 `inherit()`：

- 移除 "仅 mode 为 worktree 才继承" 的限制，使 default 模式也能继承。
- 候选顺序调整为优先 `sourceTaskId`（链根主任务）、再 `parentTaskId`（直接上游）。理由：需求要求"使用主任务的工作区"，优先读取链根 meta 可避免继承到中间任务或历史遗留数据中各自的默认目录；同时循环会跳过无 meta 的候选并回退到下一个，保持健壮。
- 继承时复制父/根 meta 的 `mode`、`rootTaskId`、`sourceDir`、`worktreePath`、`branch`、`baseRef`，将 `traceId` 设为 `input.traceId`，`state` 设为 `pending`。默认模式下 `branch` 与 `baseRef` 为 null 属正常。
- 更新注释与文档说明，明确"主任务与子任务共享同一工作区"。

2. 主任务与无 lineage 的任务候选列表为空，`inherit()` 返回 null，继续走 `prepareDefault()` 或 `prepareWorktree()`，因此默认工作区 `workspaces/taskId` 和用户指定目录覆盖的行为不变。
3. `createTaskForTrigger()` 已把 `prepare()` 返回的 `workspacePath` 通过 `updateWorkspacePath()` 写回任务，无需修改即可让子任务落库为主任务工作区。可选清理：`ensureTaskWorkspace(task.id)` 会为子任务预建一个最终不用的空目录，可评估在继承命中时跳过，但属低优先级、无功能影响。
4. 结算正确性：`finalize()`/`finalizeLocked()` 已按 `traceId` 取全链并依据 `worktreePath` 用 `markChain()` 统一标记，且 `commitAndMerge()` 默认模式按共享目录提交一次、工作树模式用 source 锁串行合并，因此共享工作区下不会重复结算；本方案不改动结算逻辑，只补测试验证。

性能与可靠性：继承仅做本地 meta 文件读写，无新增 git 操作或网络开销，复杂度 O(1)；无 meta 时安全回退到默认工作区；不改变任务创建主路径的性能特征。

避免技术债：复用既有 lineage 字段与 `GoalWorkspaceMeta`，不新增类型字段、不改数据库 schema、不引入新的派生机制（仍走 handoff 链）。

## 实现注意事项

- 严格限定在 `GoalWorkspaceService.inherit()` 及对应测试，避免波及 Router 的 `start_task`、handoff payload 结构和前端。
- 保留工作树模式既有行为：现有用例 `handoff children inherit the parent worktree` 必须继续通过。
- 兼容历史数据：若 `sourceTaskId` 指向的任务缺少 meta，循环回退到 `parentTaskId`，再回退到新建默认工作区，避免创建失败。
- 日志沿用现有 `logger` 与 EventBus，不增加逐任务日志造成刷屏；继承不额外打日志。
- 不修改 UI：lineage 已能表达主子关系，子任务的 workspacePath 与主任务一致后前端展示自然一致。

## 架构设计

改动集中在工作区准备层，链路如下（文字描述）：

- new goal 入口（前端对话框 → POST /api/tasks → createGoal → console trigger）创建主任务，Router 调用 createTaskForTrigger。
- createTaskForTrigger 调用 GoalWorkspaceService.prepare，prepare 依次尝试 inherit → prepareDefault → prepareWorktree。
- 派生任务携带 parentTaskId/sourceTaskId/traceId，inherit 命中后直接返回主任务的 worktreePath 与 meta，任务落库为主任务工作区。
- 任务完成时按 traceId 统一 commit 或 merge，整链共享一次结算结果。

## 目录结构

```
d:/my_git/opensuperagent/backend/
├── src/
│   └── execution/
│       └── goal-workspace.ts   # [MODIFY] 放宽 inherit() 的 mode 限制；候选优先 sourceTaskId 再 parentTaskId；继承主任务的 worktreePath/mode/rootTaskId/sourceDir/branch/baseRef；更新注释与文档，明确主任务与子任务共享工作区。
└── test/
    └── goal-workspace.test.ts  # [MODIFY] 新增默认模式下子任务继承主任务工作区的用例、多级链共享根工作区用例、共享工作区下 finalize 只结算一次且整链状态一致的用例；保留并回归现有工作树继承用例。
```

可选（低优先级，非必须）：`src/tasks/create.ts` 评估在继承命中时跳过为子任务预建的空默认工作区目录；不影响功能，可不改。

## Key Code Structures

无需新增接口或类型；`PrepareGoalWorkspaceInput`、`GoalWorkspaceMeta` 与 `Task` 的 lineage 字段已满足需求。