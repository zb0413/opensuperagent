---
name: 完善日志脱敏覆盖
overview: 检查发现项目已有局部 `redact` 与记忆净化，但缺少统一日志脱敏机制且多处日志绕过；计划补齐通用脱敏能力、覆盖所有日志/事件输出路径并增加测试与配置。
todos:
  - id: audit-log-sinks
    content: 使用 [subagent:code-explorer] 复核日志出口与敏感字段清单
    status: completed
  - id: core-redactor
    content: 新增统一脱敏器与安全日志器，改造 settings 配置
    status: completed
    dependencies:
      - audit-log-sinks
  - id: integrate-backend-logs
    content: 接入 EventBus、API、会话工具及后端控制台日志
    status: completed
    dependencies:
      - core-redactor
  - id: frontend-safe-logs
    content: 接入前端安全日志助手并替换页面错误日志
    status: completed
    dependencies:
      - core-redactor
  - id: verify-redaction
    content: 补充脱敏测试与配置文档并运行类型检查
    status: completed
    dependencies:
      - integrate-backend-logs
      - frontend-safe-logs
---

## 用户要求

检查项目中的日志脱敏是否已经实现，并基于现状给出可执行的补齐方案。

## 产品概述

对系统运行时日志、事件总线、控制台输出及前端错误日志中的敏感信息保护能力进行核查。核查结论是：当前仅实现部分脱敏，存在分散调用和绕过路径，尚未形成统一、默认生效的日志脱敏机制。

## 核心功能

- 确认已有脱敏能力覆盖范围与调用位置。
- 识别未脱敏的错误、请求体、工具参数和事件 payload。
- 补齐统一脱敏能力，确保日志输出默认不泄露密钥、令牌、密码、Webhook 密钥及敏感用户内容。
- 增加测试验证日志与事件输出中不包含敏感值。

## Tech Stack Selection

- 现有后端：TypeScript、Node.js 22+、Node 内置 `node:test` + `tsx --test`。
- 现有前端：React + TypeScript。
- 当前无 `winston`、`pino`、`log4js` 等日志框架，继续沿用 `console.*` 与 EventBus，不引入新日志库。
- 复用现有 `SettingsStore.redact()`、EventBus journal、memory 工具净化函数和现有测试运行方式。

## Implementation Approach

采用“边界统一净化、局部显式清洗”的策略：在日志进入 `console.*` 或 EventBus 前统一脱敏，同时对请求体、工具参数、工具结果等高风险 payload 做字段级清洗。

关键决策：

- 保留 `settings.redact(message)` 签名，内部委托给统一脱敏器，降低兼容性风险。
- EventBus 保持 `emit(input)` 调用方式不变，通过构造时注入脱敏器，在写入 journal 和通知监听器前处理 `summary` 与 `payload`。
- 不全局改写 `console`，改为提供轻量安全日志器，逐点替换生产代码中可能输出敏感信息的调用。
- 对工具日志组合使用现有 memory sanitizer 与通用脱敏器：先移除记忆正文，再对剩余字段做规则替换。
- 对 webhook 入站事件移除 `raw: body`，仅保留经过截断和脱敏的安全摘要。

性能与可靠性：

- 脱敏复杂度主要为字符串扫描与对象递归，约为 O(文本长度 乘 密钥数量) 加 O(payload 节点数)。
- 通过缓存按 settings revision 生成的密钥列表、预编译正则、限制递归深度和字符串截断上限降低开销。
- 日志路径避免重复脱敏：在 EventBus 或安全日志器入口处理一次，调用点只负责传入原始错误或对象。
- 对循环引用、超大对象、`Error.stack`、数组和嵌套对象做安全降级，避免脱敏过程本身抛错或放大日志。

## Implementation Notes

- 当前已确认 `SettingsStore.redact()` 只替换配置中已知的精确密钥，不能识别 Authorization、Bearer token、通用 secret 字段或用户正文中的敏感信息。
- 当前 EventBus 原样保存 `summary` 与 `payload`，`backend/src/events/bus.ts` 是后端日志落盘和 SSE 的关键边界。
- 已确认绕过点包括：`backend/src/app.ts` 中 pump 错误同时存在脱敏事件与未脱敏 `console.error`；`backend/src/supervisor/index.ts`、`backend/src/scheduler/index.ts` 直接输出原始错误；`backend/src/worker/controls.ts`、`backend/src/router/loop.ts`、`backend/src/handoff/index.ts` 存在未脱敏错误摘要。
- 已确认 `backend/src/channels/adapters/webhook.ts` 将 `payload: { text: body.text, raw: body }` 写入事件，应移除 `raw` 并脱敏 `text`。
- 前端多处 `console.error(error)` 可能输出服务端错误或用户输入，应使用统一安全助手替换。
- 避免修改任务正文、记忆正文本身或业务持久化数据；脱敏只作用于日志、事件摘要、事件 payload 和控制台输出。
- 保留现有 UI 时间线所需的安全字段，只替换敏感字段值，不整体清空 payload，避免破坏 Console 展示。
- 新增配置默认开启脱敏；若提供关闭开关，仅用于本地调试并在配置示例中明确风险。

## Architecture Design

- `Redactor`：纯函数模块，负责已知密钥替换、规则匹配、递归对象净化、Error 净化和字符串截断。
- `SafeLogger`：轻量封装 `console.error/warn/info/debug`，接收 Redactor，统一格式化日志参数。
- `SettingsStore`：继续作为已知密钥来源，提供 provider apiKey 和 adapter secret 列表；`redact()` 委托给 Redactor。
- `EventBus`：作为事件日志的统一边界，在持久化、pending 缓存和监听器分发前净化事件。
- Memory sanitizers：保留并复用，作为工具日志的第一层净化。
- 调用链：业务代码产生错误或 payload → 安全日志器或 EventBus → Redactor → journal 与控制台输出。

关键接口示意：

```ts
interface Redactor {
  text(value: string): string;
  value(input: unknown): unknown;
  error(input: unknown): string;
}

interface SafeLogger {
  error(...parts: unknown[]): void;
  warn(...parts: unknown[]): void;
  info(...parts: unknown[]): void;
  debug(...parts: unknown[]): void;
}
```

## Directory Structure Summary

本次改动新增统一脱敏器与安全日志器，改造后端日志边界和前端错误日志，并补充测试与配置说明。

`d:/my_git/opensuperagent/`

- `backend/src/logging/redactor.ts` # [NEW] 统一脱敏器。实现已知密钥替换、Authorization 与 Bearer token 处理、常见敏感字段识别、对象递归净化、Error 与 stack 净化、字符串截断。
- `backend/src/logging/logger.ts` # [NEW] 安全日志器。封装 `console.error/warn/info/debug`，调用 Redactor 后再输出，避免调用点重复处理。
- `backend/src/logging/index.ts` # [NEW] 导出 Redactor、SafeLogger 及默认创建函数，统一后端模块引用入口。
- `backend/src/settings/store.ts` # [MODIFY] 保留 `redact(message)` 公共方法；将现有精确密钥替换逻辑委托给 Redactor；向 Redactor 提供 provider apiKey 与 adapter secrets。
- `backend/src/config.ts` # [MODIFY] 增加可选 `logging.redact` 布尔配置，默认 true，供应用初始化选择是否启用默认脱敏。
- `backend/src/events/bus.ts` # [MODIFY] 构造时接收可选 Redactor；在 `emit()` 写入 journal、pending 和 listeners 前净化 `summary` 与 `payload`；内部 console 错误使用安全日志器。
- `backend/src/app.ts` # [MODIFY] 创建 Redactor 与 SafeLogger，注入 EventBus；替换 pump 等未脱敏 `console.error`；保留 delivery error 的脱敏行为。
- `backend/src/api/server.ts` # [MODIFY] API 异常日志与 5xx 响应继续走统一 Redactor；将 `console.error("[api]", message)` 替换为安全日志器。
- `backend/src/api/self-check.ts` # [MODIFY] 保留 `redacted()` 语义，改为委托统一 Redactor，避免多处实现漂移。
- `backend/src/session/pizza-agent.ts` # [MODIFY] 对 TOOL_EXECUTION_START/END 的 args、details、result 应用组合净化；所有 summary 与 errorText 使用统一 Redactor。
- `backend/src/session/pi-agent.ts` # [MODIFY] 与 pizza-agent 对齐，处理 tool args、details、result、prompt summary 和 error summary。
- `backend/src/memory/tools.ts` # [MODIFY] 保留现有 memory sanitizer；如需组合工具日志净化，导出可复用的工具日志清洗入口或类型守卫。
- `backend/src/channels/adapters/webhook.ts` # [MODIFY] 移除事件 payload 中的 `raw: body`；`text` 与 preview 使用脱敏和截断后的值。
- `backend/src/worker/loop.ts` # [MODIFY] 将本地 `redact()` 逻辑替换为统一 Redactor，保持失败原因可诊断。
- `backend/src/worker/controls.ts` # [MODIFY] Handoff 请求失败的事件摘要使用统一 Redactor。
- `backend/src/router/loop.ts` # [MODIFY] triage forwarding 与自动 handoff 错误摘要使用统一 Redactor。
- `backend/src/handoff/index.ts` # [MODIFY] handoff 与 finalization 错误摘要使用统一 Redactor。
- `backend/src/supervisor/index.ts` # [MODIFY] 替换数据库失败等原始 `console.error(err)` 为安全日志器。
- `backend/src/scheduler/index.ts` # [MODIFY] 替换 trigger 与 scan 失败日志为安全日志器，保留 schedule id 等安全上下文。
- `backend/src/execution/goal-workspace.ts` # [MODIFY] 审计并净化该文件中的事件 payload 与错误摘要。
- `backend/src/channels/feishu-connection.ts` # [MODIFY] 审计并净化该文件中的错误事件摘要。
- `backend/config.example.yaml` # [MODIFY] 增加 `logging.redact: true` 示例与说明，明确默认启用且生产不应关闭。
- `backend/test/log-redaction.test.ts` # [NEW] 单元测试 Redactor：已知密钥、Bearer token、敏感字段、嵌套对象、循环引用、Error、截断；测试 EventBus 与 SafeLogger 脱敏边界。
- `backend/test/settings.test.ts` # [MODIFY] 扩展现有快照脱敏断言，验证 `settings.redact()` 委托后仍隐藏 provider 与 adapter 密钥。
- `backend/test/memory.test.ts` # [MODIFY] 扩展工具日志净化断言，验证 memory 内容移除与通用脱敏组合效果。
- `frontend/src/lib/safe-log.ts` # [NEW] 前端安全错误格式化助手，识别 Error、字符串和对象中的敏感字段并输出脱敏文本。
- `frontend/src/pages/AiChatPage.tsx` # [MODIFY] 将 `console.error(error)` 替换为安全日志助手。
- `frontend/src/pages/SchedulesPage.tsx` # [MODIFY] 替换 load 与轮询失败处的 `console.error(error)`，保留用户态错误提示。
- `frontend/src/pages/MemoryPage.tsx` # [MODIFY] 替换可能输出记忆内容或请求错误的安全敏感日志。
- `frontend/src/pages/CalendarPage.tsx` # [MODIFY] 替换错误日志中的原始 error 输出。
- `frontend/src/components/ScheduleEditorDialog.tsx` # [MODIFY] 替换编辑器错误提交日志为安全日志。
- `frontend/src/components/MemoryEditorDialog.tsx` # [MODIFY] 替换记忆编辑错误日志，避免输出正文。

## Agent Extensions

### SubAgent

- **code-explorer**
- Purpose: 复核所有日志出口、事件 payload、工具参数与敏感字段，形成精确改动清单。
- Expected outcome: 输出包含绝对路径、行号、调用模式和风险等级的审计结果，指导实现与回归验证。