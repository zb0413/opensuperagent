---
name: context-overflow-nonblocking-warning
overview: "Make context/response-length overflow non-blocking: automatically compact, emit a task-scoped `warning` journal event for the UI, and remove the `responseLimit` field. Update backend context governance, session agents, UI event rendering, configs, tests, and docs."
todos:
  - id: refactor-context-runtime
    content: 用 [mcp:codegraph] 核实引用后，改造 ContextRun：async 不阻断、自动压缩、发 warning 事件并移除 responseLimit
    status: completed
  - id: update-session-agents
    content: 在 pi-agent.ts 与 pizza-agent.ts 中为 handleOverflow 增加 await 并传入当前文本
    status: completed
    dependencies:
      - refactor-context-runtime
  - id: render-warning-ui
    content: 在 shared.tsx 的 EventFeed 与 styles.css 中新增 warning 事件警示样式
    status: completed
    dependencies:
      - refactor-context-runtime
  - id: update-tests
    content: 重写 response-length-diagnostics 测试并更新 context-compaction 断言为 warning
    status: completed
    dependencies:
      - refactor-context-runtime
      - update-session-agents
  - id: update-config-docs
    content: 更新 config.ts、config.yaml、config.example.yaml 及 README 的配置与事件说明
    status: completed
    dependencies:
      - refactor-context-runtime
---

## 产品概述

调整上下文占用治理策略：当模型响应达到输出上限（`stop_reason=length`）时，不再阻断任务执行，而是自动压缩上下文、以 warning 事件通知 UI，并在任务事件（task journal）中留痕。

## 核心特性

- 上下文/响应超限不再让 Run 失败或任务阻塞，始终以压缩后的状态继续。
- 触发超限时自动构建并持久化压缩卡（聚合工作区事实、决策、踩坑、当前待办），供后续 Run 继承。
- 通过 `kind: "warning"` 的 journal 事件通知 UI，事件按任务 owner 作用域写入任务事件流并经 SSE 推送。
- 移除 `responseLimit` 字段（上层已有 `context_usage` / 实际用量事件提供诊断），不再在 payload/测试中维护该字段。
- 保留 `onOverflow` 配置项以兼容既有配置，但不再产生阻断行为。

## 技术栈

沿用现有工程，不引入新依赖：

- 后端：TypeScript + Node.js（`backend/src/context`、`backend/src/session`、`backend/src/events`），Node `node:test` 测试。
- 前端：React + TypeScript（`frontend/src/components/shared.tsx`）+ 现有 `styles.css`。
- 事件：`EventBus.emit` → 持久化 journal + SSE 广播；任务详情通过 `console-view.taskFlow` 读取 `events.list(taskId)`。

## 实现思路

1. **核心改动集中在 `ContextRun`**：把 `handleOverflow` 由同步改为 `async`，对 `stop === "length"` 无条件返回 `true`（不再读取 `onOverflow` 决定失败），并在返回前执行"确保压缩卡存在 + 发出 warning 事件"。
2. **自动压缩复用现有 `buildCompactionCard`**：提取一个 `ensureCard(currentText, usage)` 私有方法，被 `prepare()`（阈值触发）与 `handleOverflow`（超限触发）共用，避免重复逻辑（DRY）。压缩卡仍以 `compaction:<sessionId>` 稳定键写入 AgentMemory（importance 9），后续 Run 通过 `buildPromptBlock` 自然召回，实现状态继承。
3. **warning 事件与任务留痕**：`ContextRun` 已持有 `scope = session.owner`（worker 任务即 taskId），直接 `events.emit({ kind: "warning", scope })` 即可同时满足"UI 通知"与"task event 记录"，无需新增通道；事件 payload 含 `runId/reason/stopReason/ratio/inputRatio/contextWindow/limitSource/compacted/memoryKey`，**移除 `responseLimit`**。摘要保留 `maxTokens` 显示以便诊断（不使用该字段名作为 payload key，规避脱敏）。
4. **关键决策 / 权衡**：

- 保持 `onOverflow` 配置键可解析（现有 `config.yaml` 写的是 `error`，删除会导致校验失败），但逻辑上忽略其取值；schema 默认值改为 `resume` 并在注释标注 deprecated，语义统一为"不阻断 + 自动压缩 + warning"。这是最小爆炸半径的兼容方案。
- `handleOverflow` 改 async 后，两个会话实现的调用点需加 `await`；二者本就在 async 函数中，改造成本低。
- 每个超限事件都发一次 warning（不做去重），因为每次都是一次真实的响应截断，去重会丢失后续发生的信息；若担心刷屏可后续用 `emitTaskDiagnosticOnce` 按 runId 收敛，本次不做。
- 性能：压缩卡构建为 3 个并行的有上限字符块读取（`Promise.all`），仅在超限时触发，非热路径；事件写入沿用 `EventBus` 现有队列，无新增 I/O 瓶颈。

## 执行要点

- `ContextRun` 需在 `prepare()` 中缓存 `currentText`（新增私有字段），供 `handleOverflow` 自动压缩时复用；`prepare()` 原有的阈值压缩与 `context_compaction` 事件保持不变。
- `handleOverflow` 仅在 `stop === "length"` 时处理并 emit；普通 `stop`/`aborted` 仍返回 `false`，避免误报。
- 两个调用点（`pi-agent.ts`、`pizza-agent.ts`）改为 `const suppressed = usage && contextRun ? await contextRun.handleOverflow(stop, usage) : false;`，保留原有 catch/finally 的 Run 状态流转与 `finish()` 指标写入。
- 前端 `EventFeed` 中新增 `kind === "warning"` 分支：使用警示标记（金色/橙色、`!` 或 `WarningCircleIcon`）替代 R/W/S 标记，其余布局不变；不新增 i18n key，摘要文本即提示内容。
- 向后兼容：不改动 `JournalEvent` 结构、`context_usage`/`context_compaction` 事件结构；只替换 `context_overflow` 事件为 `warning`，旧事件名不再发出。

## 架构与数据流

```mermaid
flowchart LR
  M[模型响应 stop_reason=length] --> H[ContextRun.handleOverflow async]
  H --> C[ensureCard -> buildCompactionCard 持久化 AgentMemory]
  H --> W[events.emit kind=warning scope=taskId]
  W --> J[(journal)]
  W --> SSE[SSE journal/tasks]
  J --> TF[taskFlow journal]
  TF --> UI[Details > EventFeed 警示样式]
  C --> N[后续 Run prepare/buildPromptBlock 继承压缩状态]
```

## 目录结构

```
backend/
├── src/context/runtime.ts          # [MODIFY] 缓存 currentText；handleOverflow 改 async、无条件不阻断、自动压缩并发 warning 事件；移除 responseLimit；抽出 ensureCard 复用 prepare。
├── src/config.ts                   # [MODIFY] onOverflow 默认值改为 resume 并标注 deprecated/被忽略（保留枚举兼容旧配置）。
├── src/session/pi-agent.ts         # [MODIFY] await handleOverflow(stop, usage)。
├── src/session/pizza-agent.ts      # [MODIFY] await handleOverflow(stop_reason, usage)。
├── config.yaml                     # [MODIFY] 更新 onOverflow 注释：已弃用/不阻断，超限自动压缩并发 warning。
├── config.example.yaml             # [MODIFY] 同步注释说明。
├── test/response-length-diagnostics.test.ts  # [MODIFY] 改为 await；断言全策略均返回 true、事件 kind=warning、payload 无 responseLimit、自动压缩生成 memoryKey、普通 stop 不 emit。
├── test/context-compaction.test.ts # [MODIFY] await handleOverflow；将 context_overflow 断言改为 warning。
README.md                            # [MODIFY] 更新"上下文限制与占用治理"段落，删除 responseLimit 说明，描述不阻断+自动压缩+warning 事件。
README.en.md                         # [MODIFY] 同步英文说明（如存在对应段落）。
frontend/
├── src/components/shared.tsx       # [MODIFY] EventFeed 增加 kind=warning 的警示标记渲染分支。
└── src/styles.css                   # [MODIFY] 新增 .event-mark.warning 等警示样式（复用现有金色/橙色系）。
```

## Agent Extensions

### MCP

- **codegraph**
- Purpose: 在改动前核实 `ContextRun.handleOverflow`、`buildCompactionCard`、`EventFeed` 的定义与引用链，确认 async 化影响范围无遗漏。
- Expected outcome: 得到准确的符号引用与调用路径清单，保证调用点全部改造且无遗漏副作用。