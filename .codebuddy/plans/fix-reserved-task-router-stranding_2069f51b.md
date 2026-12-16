---
name: fix-reserved-task-router-stranding
overview: 修复新建 goal 的预留 Task 被 Router 误判为“已存在任务”而只做 send_to_task/reply，导致 worker 未接收、最终被 cleanup 取消（UI 显示 stop）的问题；改为对 Router 隐藏预留任务、拒绝向预留任务转发，并对残留预留任务做安全兜底。
todos:
  - id: reservation-primitives
    content: 实现预留任务判定、路由过滤和安全仓储方法
    status: completed
  - id: router-visibility
    content: 让 Router 隐藏并拒绝操作未初始化预留任务
    status: completed
    dependencies:
      - reservation-primitives
  - id: safe-adoption
    content: 实现采用幂等、兜底初始化和安全清理
    status: completed
    dependencies:
      - reservation-primitives
  - id: recovery-script
    content: 新增存量预留任务恢复脚本和命令
    status: completed
    dependencies:
      - safe-adoption
  - id: tests-verification
    content: 补充回归测试并验证状态流转
    status: completed
    dependencies:
      - router-visibility
      - safe-adoption
      - recovery-script
---

## 用户需求

修复新建 goal 后任务卡在 `pending` 预留态、没有后续处理、最终变为停止或被取消、Worker 未接收执行的问题；重新梳理创建、路由、采用、执行和清理链路，确保任务能进入正常处理流程。

## 产品概述

当前创建 goal 时会同步落库一条 `pending` 预留任务，用于让 Task runs 立即可见。但 Router 会把这条未初始化任务识别为“已存在的开放任务”，只执行转发和回复，不再调用任务创建与采用逻辑，导致任务没有 Worker 定义、没有工作区，Worker 无法接收；随后清理逻辑又把该任务取消，界面表现为 stop。

## 核心功能

- 预留任务在创建后立即可见，但对 Router 路由决策不可见。
- Router 必须通过采用流程把预留任务升级为正式任务。
- 未初始化任务不能被当作已有任务转发，也不能被 Worker 错误执行。
- 路由结束时，带有待处理输入但尚未采用的预留任务应安全兜底进入可执行状态。
- 已完成回复且无待处理输入的残留预留任务可被安全取消。
- 已有卡住或被取消的预留任务可通过恢复流程重新进入处理链路。

## 技术栈

沿用现有项目技术栈：

- 后端：Node.js 和 TypeScript
- 数据库：Prisma，SQLite 和 PostgreSQL 双 schema
- 路由与执行：Router 循环、RouterTools、WorkerLoop
- 前端：React 和 TypeScript，本次无需结构性改动
- 测试：node:test 与 tsx

## 问题链路

```mermaid
stateDiagram-v2
    [*] --> 预留任务: 创建goal同步落库
    预留任务 --> Router可见: 当前错误进入openTasks
    Router可见 --> 转发到自身: send_to_task
    转发到自身 --> 无Worker定义: definition为pending
    无Worker定义 --> Worker跳过: 未启用定义
    Worker跳过 --> 被清理取消: 状态stop
```

## 实现思路

采用“隐藏预留、强制采用、安全兜底、可恢复”的四层修复：

1. **隐藏预留任务**

- 用 `workspacePath === "pending"` 和占位定义 id `pending` 统一识别未初始化预留任务。
- Router 的 prompt、任务列表工具和按 trigger 查找任务时必须过滤预留任务，避免 Router 把它当成可执行开放任务。
- `send_to_task` 遇到预留任务时直接返回失败并提示使用 `start_task`，避免继续制造不可执行 inbox。

2. **强制正常采用**

- `start_task` 通过 `originTriggerId` 查找预留任务并采用，更新 Router 选择的 Worker 定义、workspace、skills 和 session。
- `findTaskForTrigger` 忽略预留任务，防止历史误转发产生的 inbox 让采用流程过早返回。

3. **安全兜底清理**

- Router 一轮结束后不再无条件取消所有残留预留任务。
- 若无待处理 inbox，说明本轮只是回复或无需创建任务，可取消预留任务。
- 若已有待处理 inbox，说明有输入已转发给该任务，必须用可用 Worker 定义自动采用并初始化，保证 Worker 能接收。

4. **恢复存量坏数据**

- 新增恢复脚本，扫描或按 id 恢复“预留态或被取消且仍有待处理 inbox”的任务。
- 恢复时重新开放任务状态，选择安全 Worker 定义，执行初始化，并保留原 trigger 与 lineage。

## 关键决策与权衡

- 不在 HTTP 创建阶段完成 git 初始化和 skills 快照，保持创建接口轻量；初始化仍由采用阶段完成。
- 不为 TaskStatus 新增 `running`，继续沿用 `active`，UI 已显示为 Running。
- 兜底 Worker 从当前启用的 Worker 定义中选择，避免空定义导致再次卡住；该路径只用于 Recovery，不替代 Router 正常分类。
- Task runs 仍展示预留任务，保证用户创建后立即可见；只从 Router 可见范围隐藏。

## 性能与可靠性

- 过滤条件基于已有状态字段，单次查询为常数级条件，不引入额外扫描或 N+1。
- 清理范围仅限本轮 Router 处理过的 triggerId，避免全库扫描。
- 采用逻辑复用已有 `createTaskForTrigger`，避免重复实现工作区和 session 初始化。
- 恢复脚本按指定 id 或小批量扫描执行，避免启动阶段大规模变更。

## 架构设计

```mermaid
flowchart TD
    A[创建goal] --> B[同步落库预留任务]
    B --> C[Task runs立即可见]
    B --> D[Router隐藏预留任务]
    D --> E{Router决定}
    E -->|新目标| F[start_task采用]
    E -->|回复无任务| G[取消无inbox预留]
    F --> H[初始化workspace和definition]
    H --> I[Worker接收]
    E -->|误转发或残留| J[清理时检测pending inbox]
    J --> K[自动采用兜底Worker]
    K --> I
```

## 目录结构

```text
backend/src/
├── storage/repos/tasks.ts
│   # [MODIFY] 新增可路由开放任务查询；findTaskForTrigger 忽略预留任务；新增重新开放预留任务和安全取消方法。
├── tasks/create.ts
│   # [MODIFY] 抽出 isReservation 判定与占位定义常量；保留 adoptTaskId 初始化复用；支持恢复场景重新采用。
├── router/tools.ts
│   # [MODIFY] listTasks/readTask/sendToTask 屏蔽预留任务；startTask 保持采用语义；新增预留任务安全兜底和恢复采用入口。
├── router/loop.ts
│   # [MODIFY] prompt 使用可路由任务列表；移除无条件取消；改为调用安全 reconcile 流程。
├── router/prompts.ts
│   # [MODIFY] 更新 Router 系统提示，明确未初始化任务不能作为 send_to_task 目标，新目标必须通过 start_task。
├── llm/tools-router.ts
│   # [MODIFY] 更新 list_tasks、read_task、send_to_task、start_task 工具描述，避免 LLM 误用预留任务。
├── app.ts
│   # [MODIFY] 暴露预留任务恢复入口，提供启用 Worker 定义选择，供 Router 兜底和恢复脚本复用。
├── api/server.ts
│   # [OPTIONAL] 如需管理端触发恢复，可新增受控接口；默认不新增公开接口。
└── scripts/recover-reserved-tasks.ts
    # [NEW] 恢复指定或可疑预留任务：重新开放、选择兜底 Worker、初始化、保留 inbox。
backend/
├── package.json
│   # [MODIFY] 新增恢复脚本命令，例如 recover:reservations。
└── test/
    ├── tasks-api.test.ts
    │   # [MODIFY] 补充预留任务不可被 send_to_task、清理兜底、重新采用和状态流转覆盖。
    └── router-triage.test.ts
        # [MODIFY] 补充 Router prompt 和 list_tasks 不暴露预留任务、误转发不产生不可执行任务。
```

## 关键代码结构

```ts
// 统一识别未初始化预留任务
isReservation(task: Task): boolean;

// 仅供 Router 决策使用，过滤未初始化预留任务
listRoutableOpen(): Promise<Task[]>;

// 清理本轮 trigger 对应预留任务：无 inbox 则取消，有 inbox 则采用兜底 Worker
reconcileReservations(input: {
  triggerIds: string[];
  fallbackDefinition: WorkerDefinitionSpec;
}): Promise<void>;
```