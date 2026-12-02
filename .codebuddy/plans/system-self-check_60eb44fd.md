---
name: system-self-check
overview: 在 System Settings 页面新增「系统自检」功能：后端提供统一自检 API，主动探测外部模型 API，并汇总 worker/router/watchdog/数据库等子系统的初始化状态与错误信息；前端新增标签页展示状态、耗时与错误详情。
design:
  architecture:
    framework: react
    component: shadcn
  styleKeywords:
    - 企业控制台
    - 克制留白
    - 状态清晰
    - 温暖砖红主色
    - 轻量动效
  fontSystem:
    fontFamily: PingFang SC
    heading:
      size: 20px
      weight: 600
    subheading:
      size: 13px
      weight: 600
    body:
      size: 11px
      weight: 400
  colorSystem:
    primary:
      - "#C3694E"
      - "#CB7255"
    background:
      - "#FFFFFF"
      - "#F3F4F3"
    text:
      - "#272C29"
      - "#6E7269"
    functional:
      - "#2E7D5B"
      - "#A86B1F"
      - "#B9483E"
      - "#3B6FB6"
todos:
  - id: verify-targets
    content: 使用 [mcp:codegraph] 核对自检相关符号、路由和前端调用点
    status: completed
  - id: backend-self-check
    content: 实现后端自检服务、短超时支持和自检 API 路由
    status: completed
    dependencies:
      - verify-targets
  - id: backend-tests
    content: 新增 self-check.test.ts 覆盖成功、失败和未配置场景
    status: completed
    dependencies:
      - backend-self-check
  - id: frontend-api-i18n
    content: 扩展 api.ts 类型方法并补齐中英文案
    status: completed
    dependencies:
      - backend-self-check
  - id: frontend-ui
    content: 新增 SelfCheckPanel 并在 SystemPage 增加自检标签页
    status: completed
    dependencies:
      - frontend-api-i18n
  - id: styling-verification
    content: 补充状态样式并运行测试、类型检查和构建
    status: completed
    dependencies:
      - frontend-ui
      - backend-tests
---

## 用户原始需求

“system settings 页面增加系统自检，功能验证外部模型api是否可用，worker，router，watchdog，数据库等初始化是否正常，显示状态和错误信息”

## 产品概述

在系统设置页新增“系统自检”标签页。用户手动点击运行后，后端执行一组只读检查：主动探测外部模型 API 可用性，并汇总数据库、Router、Worker、Watchdog 及调度器等核心初始化状态；前端以清晰的状态标识、耗时、详情和错误信息展示结果。

## 核心功能

- 新增独立“系统自检”标签页和“运行自检”按钮，页面加载时不自动请求外部模型。
- 对已配置的每个模型 Provider 使用一个模型发起最小 chat 请求，验证外部 API 是否可用并记录延迟。
- 检查数据库是否可执行轻量查询，展示数据库类型、数据目录和异常信息。
- 检查 Router、Worker、Watchdog、调度器的配置、运行时状态、队列或最近运行状态。
- 聚合总体状态，逐项显示正常、警告、失败、跳过状态；失败信息脱敏后展示。
- 不会在自检过程中修改配置、启动任务或调用具有副作用的恢复逻辑。

## Tech Stack Selection

- 后端沿用 Node.js ESM + TypeScript、原生 `node:http` 的 `ApiServer`、Prisma/Store 抽象、`node:test` 测试。
- 前端沿用 React 19 + TypeScript + Vite、Tailwind CSS v4、项目内 `components/ui` 按钮和 Phosphor 图标。
- 文案沿用自定义 i18n 字典，需同时补充 `en.ts` 与 `zh.ts`。
- 样式沿用 `styles.css` 中 `.panel`、`.settings-tabs`、`.status-pill`、`.error-banner` 等既有类。

## Implementation Approach

新增后端自检服务和受鉴权保护的 `POST /api/system/self-check`，前端调用该接口并在 SystemPage 中以标签页形式渲染结果。自检以只读、无副作用为原则：外部模型走真实最小请求，内部组件状态从已有配置、Store、事件和轻量查询派生。

关键决策：

- 手动触发而非页面加载自动触发，避免无预期的外部网络请求和模型费用。
- 复用现有 `LlmClient.test()` 和 `SettingsStore.provider()/resolve()/redact()`，不重复实现鉴权和请求协议。
- 不调用 `Supervisor.check()`，因为连续数据库失败时会 `process.exit(1)`；改为只做轻量 DB 查询。
- RouterLoop、WorkerLoop、Supervisor、Scheduler 的内部运行标志均为私有且无 getter，沿用 `ConsoleView` 的做法从持久化状态和事件派生，避免侵入式改造。
- 自检结果设计为可增长的 `checks[]`，后续新增检查项只需追加一个检查函数，不需改变前端结构。

性能与可靠性：

- 检查集合整体复杂度为 O(P + C)，P 为 Provider 数，C 为固定内部组件数；主要瓶颈是外部模型网络调用。
- Provider 探测使用 `Promise.allSettled`，并可限制并发为 3；为 `LlmClient` 增加默认 120000ms 的可选 `timeoutMs`，自检使用更短超时如 10000ms，避免按钮长时间无响应。
- 所有失败写入对应 check 的 `error` 字段，经 `redact()` 脱敏；不返回 apiKey、请求头或模型原始响应。

## Implementation Notes

- 保持现有 `GET /api/system` 不变，新增独立端点，避免破坏现有前端和测试。
- 新端点放在 `authorize()`、同源校验和 JSON 校验之后；客户端发送 `{}` body，服务端用 `readJson(req)` 消费。
- 每个检查项只包含 `id/label/status/detail/error/latencyMs`，不要返回密钥或完整配置对象。
- Router/Worker/Watchdog 状态应复用 `settings.ready`、`settings.routing`、`app.enabledDefinitions()`、`store.sessions.getByOwner()`、`store.inbox.listPending()` 和 `events.list()`。
- 数据库检查只执行一次轻量查询，例如 `app.store.tasks.countActive()`；不调用迁移、恢复或进程退出逻辑。
- Provider 探测结果不要回显模型输出，避免模型回显凭据；只记录成功、延迟和错误信息。
- 前端运行中用 `AbortController` 或取消标记避免卸载后 setState；按钮在请求期间禁用。
- 文案键按现有字母序插入中英文文件；无后端错误时显示逐项状态，整体请求失败时显示 `.error-banner`。

## Architecture Design

- 后端分层：
- `ApiServer`：负责鉴权、请求解析和响应。
- `runSelfCheck(app)`：编排检查并聚合状态。
- `SettingsStore` / `LlmClient` / `Store` / `ConsoleView` 派生逻辑：提供只读数据。
- 前端分层：
- `api.ts`：定义接口契约并封装请求。
- `SelfCheckPanel.tsx`：管理运行状态和结果展示。
- `SystemPage.tsx`：挂载新标签页。
- 数据流：用户点击运行 → `api.selfCheck()` → 后端执行只读检查 → 返回 `SelfCheckReport` → 前端渲染总览和逐项结果。

## Directory Structure

本项目为既有项目，改动集中在后端自检 API、前端自检面板、类型文案和测试。

```text
opensuperagent/
├── backend/
│   ├── src/
│   │   ├── api/
│   │   │   ├── self-check.ts          # [NEW] 自检服务。定义 SelfCheckStatus/SelfCheckItem/SelfCheckReport，编写数据库、外部模型 Provider、Router、Worker、Watchdog、调度器等检查函数并聚合总体状态。
│   │   │   └── server.ts              # [MODIFY] 引入自检服务，新增 POST /api/system/self-check 路由，使用 readJson(req) 后返回报告。
│   │   ├── llm/
│   │   │   └── client.ts              # [MODIFY] LlmClient 构造函数增加可选 timeoutMs 参数，request() 使用该超时；默认值保持 120000ms，现有调用不受影响。
│   ├── test/
│   │   └── self-check.test.ts         # [NEW] 基于 tasks-api.test.ts 的 harness，覆盖未配置、探测成功、探测失败、数据库检查与响应脱敏。
├── frontend/
│   ├── src/
│   │   ├── api.ts                     # [MODIFY] 新增 SelfCheckStatus/SelfCheckItem/SelfCheckReport 类型和 api.selfCheck() 方法。
│   │   ├── components/
│   │   │   └── SelfCheckPanel.tsx     # [NEW] 自检面板。包含运行按钮、加载态、总体状态、逐项状态、耗时、详情和错误展示。
│   │   ├── pages/
│   │   │   └── SystemPage.tsx         # [MODIFY] 增加“系统自检”标签页并渲染 SelfCheckPanel。
│   │   ├── locales/
│   │   │   ├── en.ts                  # [MODIFY] 增加系统自检相关英文文案。
│   │   │   └── zh.ts                  # [MODIFY] 增加系统自检相关中文文案。
│   │   └── styles.css                 # [MODIFY] 增加自检结果列表、状态徽标、错误详情和窄屏响应式样式。
```

## Key Code Structures

```ts
export type SelfCheckStatus = "ok" | "warning" | "error" | "skipped";

export interface SelfCheckItem {
  id: string;
  label: string;
  status: SelfCheckStatus;
  detail: string;
  error?: string;
  latencyMs?: number;
}

export interface SelfCheckReport {
  checkedAt: string;
  status: SelfCheckStatus;
  checks: SelfCheckItem[];
}
```

```ts
export function runSelfCheck(app: App): Promise<SelfCheckReport>;
```

## 设计风格

沿用系统设置页的企业控制台风格，以克制留白、清晰分区和状态可读性为核心。新增自检标签页不引入新导航层级，使用现有面板、按钮和状态徽标体系，保持桌面端设置页的一致性。

## 页面规划：系统设置页新增自检标签

1. 页头与标签栏：复用现有 PageHeading 和 settings-tabs，在“运行状态 / 模型与 Provider / 消息适配器”后增加“系统自检”。
2. 自检概览区：面板顶部显示自检说明、最近检查时间和总体状态；右上角放置“运行自检”按钮，运行中禁用并显示旋转图标。
3. 检查列表区：以纵向列表展示数据库、外部模型 API、Router、Worker、Watchdog、调度器等项目，每项包含状态徽标、简短详情和耗时。
4. 错误详情区：失败项在卡片内展开可读错误信息，使用既有错误色和等宽细节文本；整体请求失败时显示顶部 error-banner。
5. 响应式表现：宽屏使用双列概览加单列结果，窄屏自动改为单列，按钮和状态徽标保持足够点击区域与可读性。

## 交互细节

- 初次进入显示空态说明，不自动运行。
- 运行中按钮显示“检查中…”，状态项暂不显示旧结果，避免误导。
- 完成后按错误、警告、正常、跳过排序或保持固定顺序；建议固定顺序以便用户形成稳定预期。
- hover 时卡片边框轻微加深，状态变化不使用夸张动画。

## Agent Extensions

### MCP

- **codegraph**
- Purpose: 在实现前核对后端自检相关类型、路由、LlmClient 构造函数和前端 SystemPage/api.ts 的调用点。
- Expected outcome: 确认符号名称、依赖关系和受影响文件清单准确，减少路径或接口偏差。