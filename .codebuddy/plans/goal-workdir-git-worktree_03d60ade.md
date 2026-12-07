---
name: goal-workdir-git-worktree
overview: 为 Overview 页新建 Goal 增加可选工作目录：后端将目录（含默认路径）托管为 git 仓库，为每个 Goal 创建独立 worktree 作为工作目录，成功完成后自动提交并合并回原目录，失败/冲突时保留现场。
todos:
  - id: frontend-goal-dialog
    content: Overview 弹窗增加可选工作目录输入并提交
    status: completed
  - id: git-workspace-core
    content: 实现 git 托管、worktree 准备与合并服务
    status: completed
  - id: backend-wiring
    content: 接入创建、继承与终态，并用 [subagent:code-explorer] 复核调用链
    status: completed
    dependencies:
      - git-workspace-core
  - id: tests
    content: 补充后端单测与前端 e2e 覆盖
    status: completed
    dependencies:
      - frontend-goal-dialog
      - backend-wiring
  - id: verification
    content: 运行类型检查、单测与 e2e 回归
    status: completed
    dependencies:
      - tests
---

## 用户需求

在 Overview 页新建 Goal 时，可填写一个可选的工作目录；后端把该目录托管为 Git 仓库，并为每个 Goal 创建独立 Git worktree 作为实际工作目录，任务成功完成后把改动提交并合并回原目录。不填写工作目录时，使用系统默认工作区路径，该路径同样必须受 Git 管理。

## 已确认行为

- 指定的目录不存在时：自动创建目录、初始化 Git 并完成首次提交后使用。
- 指定目录已存在但不是 Git 仓库时：初始化 Git 并对已有文件做首次提交；已是仓库则直接使用。
- 合并时机：仅任务成功完成后提交并合并；失败、取消的分支与 worktree 保留供排查。
- 合并冲突时：不强制覆盖原目录，中止合并并保留 worktree 与分支，通过任务事件或结果提示人工处理。
- 同一 Goal 的后续 Handoff 子任务继续使用同一 worktree；整条任务链成功后才合并。
- 前端保持向后兼容：不填写工作目录时请求体与现有格式一致。

## 技术栈

沿用现有工程，不引入新依赖：

- 后端：Node.js 22+、TypeScript ESM、Prisma（SQLite / PostgreSQL）、`node:test`。
- 前端：React 19、Vite、Tailwind CSS 4、Radix Dialog、现有 i18n 双语字典。
- Git 操作：沿用 `backend/src/api/workspace-view.ts` 中 `execFileSync("git", args, { timeout: 10000 })` 的模式，参数数组传递，禁止 shell 拼接。
- 验证：`npm test`、`npm run typecheck`、`npm run test:e2e`。

## 实现思路

1. 新增 `GoalWorkspaceService`，负责：校验并规范化工作目录、按需 `git init` 与首次提交、创建独立分支 worktree、持久化元数据、成功时提交并合并、冲突时保留现场。
2. 复用现有 `Task.branch` 字段记录 worktree 分支；元数据写入 `DATA_ROOT/tasks/<taskId>/goal-workspace.json`，不改动 Prisma schema、迁移和生成客户端，降低影响面。
3. worktree 路径沿用现有约定 `DATA_ROOT/workspaces/<taskId>/repo` 并直接写入 `task.workspacePath`；`backend/src/worker/loop.ts` 已把该字段作为会话 cwd，无需改会话层。
4. 默认模式在工作区根目录 `git init`，任务成功后仅提交；无回写目标。
5. 通过 `sourceTaskId`、`parentTaskId` 读取父任务元数据实现 Handoff 子任务继承 worktree；终态时用 `store.tasks.listByTraceId` 判断整条链是否全部成功。
6. 合并仅在 `WorkerControls.submitResult` 的结果落库与 Handoff 触发完成后调用；取消路径复用 `app.ts` 现有的 `onStop` 回调通知服务。

## 实现要点与注意事项

- 目录校验：非空字符串、无控制字符、解析为绝对路径、已存在时必须是目录；不存在则 `mkdir -p`。以指定目录自身为仓库根，若位于更大仓库内部但非仓库根，也在该目录执行 `git init`，避免把无关文件纳入 worktree。
- 首次提交使用 `git -c user.name=OpenSuperAgent -c user.email=agent@local init/add/commit --allow-empty`，确保空目录也有 HEAD，否则 `git worktree add` 会失败。
- worktree 分支名使用 `goal/<taskId>`，天然唯一；合并前检查源目录 `git status --porcelain` 是否干净，脏工作区直接标记为阻塞并提示人工处理。
- 合并流程：worktree 内 `git add -A` + commit（无改动则跳过），源目录执行 `git merge --no-ff goal/<taskId>`；失败时 `git merge --abort`，保留分支与 worktree，写入元数据并发事件。
- 同一源目录的合并用进程内按 realpath 分组的 Promise 队列串行化；元数据 `state` 提供幂等保护，重启后未完成的合并状态可人工恢复。
- 事件日志复用 `EventBus.emit({ scope: taskId, kind: "error" | "info" })`，只记录简短原因与路径，不输出命令大对象或敏感信息。
- 保持 `POST /api/tasks` 兼容：仅在 `workingDir` 非空时加入请求体，避免破坏现有 e2e 对 `{ text }` 的断言。
- `createTaskForTrigger` 先准备 worktree，再复制 handoff 文档到 worktree；skills 快照仍在 `paths.taskSkills(taskId)`，不污染提交。

## 架构设计

```mermaid
flowchart LR
  UI[Overview New Goal Dialog] --> API[POST /api/tasks]
  API --> APP[createConsoleGoal]
  APP --> CREATE[createTaskForTrigger]
  CREATE --> GW[GoalWorkspaceService prepare]
  GW --> GIT[(Git repo and worktree)]
  GW --> META[(goal-workspace.json)]
  CREATE --> TASK[(Task workspacePath)]
  TASK --> WORKER[Worker loop cwd]
  WORKER --> CTRL[submitResult completed]
  CTRL --> FIN[GoalWorkspaceService finalize]
  FIN --> META
  FIN --> GIT
  FIN --> SRC[Source directory merge]
```

## 目录结构

```text
frontend/
├── src/App.tsx                      # [MODIFY] 新建 Goal 表单：新增 workingDir state、输入控件、提交传参与成功后清空；复用 .field-label / .text-input 样式。
├── src/api.ts                       # [MODIFY] createTask(text, workingDir?) 仅在非空时向请求体加入 workingDir。
├── src/locales/en.ts                # [MODIFY] 增加 shell.requestWorkingDir 等英文文案。
├── src/locales/zh.ts                # [MODIFY] 增加对应中文字案。
└── src/styles.css                   # [MODIFY] 为弹窗内新字段补充少量间距样式，沿用现有配色。
e2e/
└── app.spec.ts                      # [MODIFY] 保留原请求体断言，新增填写工作目录后断言 workingDir 提交。
backend/
├── src/execution/git.ts             # [NEW] 统一 git 命令执行器：参数数组、10s 超时、错误归一，供 workspace-view 与新服务复用。
├── src/execution/goal-workspace.ts  # [NEW] GoalWorkspaceService：目录准备、首次提交、worktree 创建、元数据读写、继承、成功提交与合并、冲突保留现场、按源目录串行化。
├── src/execution/workspace.ts       # [MODIFY] 复用统一 git 执行器，保留 createWorktree 兼容接口。
├── src/api/workspace-view.ts        # [MODIFY] 改用共享 git 执行器，避免重复实现。
├── src/api/server.ts                # [MODIFY] POST /api/tasks 解析并校验 body.workingDir，传入 createConsoleGoal。
├── src/app.ts                       # [MODIFY] createConsoleGoal 透传 workingDir；实例化服务；把任务终态与 onStop 回调接入 finalize。
├── src/tasks/create.ts              # [MODIFY] 可选工作目录参数、worktree 准备、branch 写入、元数据落盘、按 lineage 继承工作区。
├── src/worker/controls.ts           # [MODIFY] 新增可选 onTaskSettled 回调，在结果提交与 Handoff 完成后通知合并服务。
├── test/goal-workspace.test.ts      # [NEW] 覆盖目录不存在、非 git 目录、git 仓库、默认模式、成功合并、失败/取消、冲突、链式继承。
└── test/tasks-api.test.ts           # [MODIFY] 覆盖 POST /api/tasks 带与不带 workingDir 的行为及任务 workspacePath。
```

## 关键代码结构

```ts
interface GoalWorkspaceMeta {
  version: 1;
  mode: "worktree" | "default";
  rootTaskId: string;
  traceId: string;
  sourceDir: string | null;
  worktreePath: string;
  branch: string | null;
  baseRef: string | null;
  state: "pending" | "merged" | "committed" | "conflict" | "blocked";
  detail?: string;
}
```

```ts
type CreateTaskBody = {
  text: string;
  workingDir?: string;
};
```

## Agent Extensions

### SubAgent

- **code-explorer**
- Purpose: 核验所有任务创建入口、终态转换点与 workspacePath 消费方，确保元数据继承与合并钩子无遗漏。
- Expected outcome: 输出确认后的调用链清单及潜在遗漏点，供后端接线任务逐项核对。