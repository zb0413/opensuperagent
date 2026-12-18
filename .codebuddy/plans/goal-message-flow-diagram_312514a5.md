---
name: goal-message-flow-diagram
overview: 基于源码梳理从前端创建 goal 到任务终态的完整消息流转，产出一份中文 Markdown 文档，包含 Mermaid 主线时序图、分支流程图、状态机图和代码位置索引。
todos:
  - id: verify-flow-evidence
    content: 使用 [mcp:codegraph] 与 [subagent:code-explorer] 复核全链路证据
    status: completed
  - id: write-main-sequence
    content: 编写创建 goal 到结果交付的主时序图
    status: completed
    dependencies:
      - verify-flow-evidence
  - id: write-branch-flow
    content: 编写路由分叉、控制指令、交接续接与异常分支图
    status: completed
    dependencies:
      - verify-flow-evidence
  - id: write-status-index
    content: 整理状态机、消息契约与代码索引表
    status: completed
    dependencies:
      - verify-flow-evidence
  - id: review-doc
    content: 审校术语、证据与图表可渲染性
    status: completed
    dependencies:
      - write-main-sequence
      - write-branch-flow
      - write-status-index
---

## 用户诉求

查看 `d:/my_git/opensuperagent` 源码，描述从用户创建 goal 开始，到任务进入最终状态为止的完整消息流转，并产出一份中文流程图文档。

## 交付内容

- 覆盖主链路：前端提交 goal、API 接收、Ingress 归一化与路由、Router 决策、Worker 执行、结果交付、前端刷新。
- 覆盖关键分支：单团队 triage 直连与多团队 LLM 路由、续接、交接、改派、steer、stop、等待补充输入、失败与超时。
- 用图示清晰呈现消息在用户、前端、API、Storage、Router、Worker、Delivery 之间的传递关系。
- 附带状态说明与代码位置索引，确保每条主要流转都能追溯到源码。

## 交付物与技术形式

- 新增仓库根目录文档：`目标消息流转图.md`。
- 文档使用 Markdown 编写，图表使用 Mermaid 代码块表达，便于在现有 Markdown 阅读器中直接渲染。
- 不修改业务代码，不调整配置，不重构已有文档；参考 `核心组件架构图.md` 的中文表达和图表风格。

## 实施方法

- 以源码为唯一事实来源，先复核 `createGoal`、`Ingress.accept`、`RouterLoop.tick`、`WorkerLoop.tickAll`、`WorkerControls.submitResult`、`DeliveryService.flushPending` 的调用链。
- 文档按“主链路时序图、关键分支流程图、状态机图、消息与幂等键说明、代码索引表、与现有文档的差异说明”组织。
- 主时序图从 `POST /api/tasks` 开始：API 校验 workingDir，调用 `app.createGoal()`，Console Ingress 建 Trigger 与 router Inbox，`reserveTaskForTrigger()` 同步占位，API 返回 201 并触发 pump。
- Router 部分区分两条路径：单团队非 handoff 由 `forwardToTeamTriage()` 直接走 triage；多团队由 Router LLM 调用 `start_task`、`send_to_task`、`stop_task`、`reply` 和 memory 工具。
- Worker 部分描述 Inbox 消费、Task 状态从 pending 或 waiting 进入 active、Run 进入 submitted、Agent 回合、工具调用、`_submit_result` 或 `_result`、结果写回与交付入队。
- 分支图描述 steer 中断、stop 取消、handoff 或 continue 重新经 Router 建新 Task、answers 唤醒 waiting Task、预算超限或 Supervisor 超时导致 failed、Delivery 失败分级。
- 状态机图使用源码准确命名：TaskStatus 为 pending、active、waiting、completed、failed、cancelled；RunStatus 为 pending、submitted、completed、failed、aborted；明确不使用 queued 或 running。

## 实施注意事项

- 图中事件与对象名保持源码一致，例如 Trigger、Inbox、ToolAction、Journal、Delivery、workspacePath、traceId、idempotencyKey。
- `control=stop` 不进入 Inbox；普通 goal 才生成 router Inbox；已有线程订阅时可能直接路由到 Task。
- `start_task`、`submit_result`、`reply`、`handoff` 需标注幂等约束，避免图示暗示重复执行会重复建 Task 或重复交付。
- 目标完成不等于只有 completed：需说明 waiting 表示等待补充输入，failed、cancelled 也属于终态。
- UI 获取结果主要通过 SSE 事件触发刷新与定时 overview 拉取，不应描述为 Worker 直接把结果推送进前端组件。
- 文档中的源码引用采用 `文件:行号` 或函数名锚点，行号漂移时以函数名为准。
- 该任务无运行时代码改动，因此无运行时性能影响；重点是文档可读性和图示准确性。

## 目录结构

```text
d:/my_git/opensuperagent/
└── 目标消息流转图.md  # [NEW] 中文消息流转文档。包含主链路 Mermaid 时序图、分支流程图、状态机图、消息契约说明、幂等键说明、源码位置索引，并与现有 核心组件架构图.md 的描述保持一致但不修改原文件。
```

## Agent Extensions

### MCP

- **codegraph**
- Purpose: 复核关键符号、调用链和源码位置，包括 createGoal、Ingress.accept、RouterLoop.tick、WorkerLoop.tickAll、submitResult、flushPending。
- Expected outcome: 获得可验证的函数级调用路径与源码证据，避免图表出现虚构 API 或错误上下游关系。

### SubAgent

- **code-explorer**
- Purpose: 复核分支条件与状态写入点，包括单团队直连、多团队路由、handoff、continue、stop、steer、answers、失败与超时。
- Expected outcome: 输出分支触发条件、状态迁移位置和 file:line 证据，支撑文档中的分支图与代码索引表。