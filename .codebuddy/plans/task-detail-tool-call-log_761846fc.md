---
name: task-detail-tool-call-log
overview: 在 task detail 的「事件日志」tab 中展示工具调用及其返回结果：将 journal 中的 `tool`/`tool_result` 事件按 toolCallId 配对，显示工具名、参数 JSON、结果与错误状态；不改动后端。
todos:
  - id: extend-event-feed
    content: 在 shared.tsx 的 EventFeed 增加可选工具详情开关与 tool/tool_result 配对渲染
    status: completed
  - id: enable-task-log
    content: 在 Details.tsx 事件日志 tab 启用工具调用详情展示
    status: completed
    dependencies:
      - extend-event-feed
  - id: add-i18n-and-styles
    content: 补齐 en.ts、zh.ts 文案与 styles.css 工具日志样式
    status: completed
    dependencies:
      - extend-event-feed
  - id: add-e2e-coverage
    content: 在 fixtures.ts 增加工具事件并在 app.spec.ts 验证展示
    status: completed
    dependencies:
      - enable-task-log
      - add-i18n-and-styles
---

## 产品概述

在 task detail（任务执行详情）的现有「事件日志」tab 中，展示每一次工具调用及其返回结果，让 Worker 的实际执行过程可在同一条日志流中被直接查看和排查。

## 核心功能

- 事件日志 tab 同时展示 `tool`（工具调用）与 `tool_result`（返回结果）事件，按 `toolCallId` 配对成一条记录，并保持原有时间顺序。
- 每条工具记录包含工具名、调用参数、返回结果、成功/失败/进行中状态及发生时间。
- 超长参数或结果 JSON 做截断展示，避免撑大日志与页面；缺少配对信息的历史事件单独成行展示结果。
- 仅在 task detail 的「事件日志」tab 启用该增强，Router 页面与首页精简事件流的表现保持不变。

## 技术栈

- 前端：React 18 + TypeScript + Vite，全局 CSS（`frontend/src/styles.css`），Phosphor 图标，shadcn/ui Dialog。
- 国际化：`frontend/src/i18n.ts` + `frontend/src/locales/en.ts`、`zh.ts`。
- 测试：Playwright e2e（`e2e/fixtures.ts`、`e2e/app.spec.ts`）。
- 后端：Node.js + TypeScript；本需求无需改动后端。

## 实现方案

采用「可选 prop 开关 + 单一日志流内配对」策略：为 `EventFeed` 增加 `showToolDetails?: boolean`（默认 false），只有 task detail 的日志 tab 传入 true。组件内部把 `tool` 与 `tool_result` 事件按 `toolCallId` 配对为一条日志项，渲染工具名、参数、结果与状态。

数据流：后端 `taskFlow()` 已返回完整 journal（最多 300 条，`tool` 与 `tool_result` 均携带 payload）→ 前端 `EventFeed` 做纯派生处理：解析 payload → 按 `toolCallId` 配对并截断 → 渲染日志项。沿用现有 4 秒轮询刷新，不新增请求。

关键决策与理由：

- **不改后端**：journal 已含 `args`、`result`、`isError`、`details`，新增 API 或存储字段属于不必要改动。
- **prop 开关而非改默认过滤逻辑**：`EventFeed` 被 RouterPage、App 首页复用，开关可保证 compact 与 router 视图零影响， blast radius 最小。
- **配对而非逐条平铺**：用 `toolCallId` 关联可避免「调用」和「结果」两条重复行干扰阅读，同时保持时间顺序和单一日志流。
- **截断展示**：工具结果 JSON 可能很大，限制字符数并允许滚动，避免 DOM 膨胀；payload 类型为 `unknown`，统一走类型守卫后再渲染。

性能与可靠性：日志上限 300 条，配对用 Map/Set 完成，时间复杂度 O(n)；实际仅渲染前 60 条日志项，避免大量 JSON 节点。无 N+1 请求、无额外轮询开销。

## 实现注意事项

- `JournalEvent.payload` 为 `unknown`，必须用类型守卫确认为 plain object 后再读取 `args`、`result`、`isError`、`details`；字符串或数组结果也要能展示。
- 历史事件可能缺少 `toolCallId`：用 `summary` 中「工具名 → 结果摘要」的前缀做兜底匹配；仍匹配不到时将 `tool_result` 单独渲染为结果行。
- `pump` 事件始终过滤；`compact` 模式即使误传 `showToolDetails` 也不展开工具详情。
- 首行沿用后端已 `redact` 的 `summary`，原始 JSON 仅做字符截断展示，不在前端另存或打印 payload 到控制台。
- 保留已有 `details.skillLoads` 对 `tool_result` 的读取逻辑，二者互不干扰。

## 目录结构

```
frontend/src/
├── components/
│   ├── shared.tsx     # [MODIFY] EventFeed 增加 showToolDetails 可选 prop；新增 payload 类型守卫、JSON 截断格式化函数；按 toolCallId 将 tool/tool_result 配对为统一日志项（call/result/event 三种形态），渲染工具名、参数、结果与失败/进行中状态；默认行为与其他调用方保持不变。
│   └── Details.tsx    # [MODIFY] 「事件日志」tab 的 EventFeed 调用处传入 showToolDetails，使该 tab 展示工具调用详情；其余 tab 不动。
├── locales/
│   ├── en.ts          # [MODIFY] 在 shared.* 区块按字母序新增工具调用、参数、结果、失败、进行中、截断提示等英文文案键。
│   └── zh.ts          # [MODIFY] 同步新增上述键的中文文案。
└── styles.css         # [MODIFY] 在 .event-feed 相关样式区新增工具调用日志项样式：工具头部、状态标签、参数/结果 pre 块（等宽字体、最大高度、滚动、自动换行）、错误态配色。
e2e/
├── fixtures.ts        # [MODIFY] 为 taskFlowFixture.journal 增加带 args/result/isError payload 的 tool 与 tool_result 事件，模拟真实工具调用。
└── app.spec.ts        # [MODIFY] 新增用例：打开 task detail → 切到「事件日志」→ 断言工具名、参数与返回结果可见。
```

## 关键代码结构

无新增跨模块接口；`EventFeed` 的公开契约仅在原有 props 上追加一个可选布尔字段 `showToolDetails`（默认 false），配对与渲染逻辑为组件内部实现。