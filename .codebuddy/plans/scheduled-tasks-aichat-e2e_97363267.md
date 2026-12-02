---
name: scheduled-tasks-aichat-e2e
overview: 基于现有 Playwright + mock API 方式扩展 e2e：先整理定时任务（创建/规则、列表启停、下发执行、结果展示与刷新后仍存在）及 AI Chat（新建会话、会话切换）的测试点，再落地 fixtures 状态机与测试规格并验证通过。
todos:
  - id: collect-test-points
    content: 用 [subagent:code-explorer] 复核契约并整理测试点清单
    status: completed
  - id: extend-mock-fixtures
    content: 扩展 fixtures.ts 和 mocks 状态机
    status: completed
    dependencies:
      - collect-test-points
  - id: schedule-create-list-tests
    content: 实现定时任务创建、规则校验与列表启停 e2e
    status: completed
    dependencies:
      - extend-mock-fixtures
  - id: schedule-dispatch-result-tests
    content: 实现下发执行与结果保留 e2e
    status: completed
    dependencies:
      - extend-mock-fixtures
  - id: aichat-tests
    content: 实现 AI Chat 新建会话与切换 e2e
    status: completed
    dependencies:
      - extend-mock-fixtures
  - id: run-and-stabilize
    content: 运行并稳定全部 e2e 用例
    status: completed
    dependencies:
      - schedule-create-list-tests
      - schedule-dispatch-result-tests
      - aichat-tests
---

## 用户要求

查看本地 `http://localhost:5173/` 页面，更新 `d:/my_git/opensuperagent/e2e`。采用扩展现有 mock API 的方式，不启动真实后端，新增覆盖定时任务和 AI Chat 的端到端测试，并先整理测试点。

## 产品概述

为 OpenSuperAgent 的定时任务和 AI 会话流程补充稳定、可重复的浏览器端回归用例。测试通过可控的 mock 数据模拟任务创建、派发执行和结果保留，并在页面上验证对应的列表、状态徽标、日历时间线和会话选中态。

## 核心测试点

- 定时任务创建与规则校验：新建入口、必填字段、Form 和 Cron 切换、cron 表达式与间隔字段、下次 5 次运行预览、创建请求载荷正确。
- 列表与启停：列表展示、搜索和状态过滤、空态、启用停用开关、编辑、删除、Run now 手动触发请求。
- 下发执行：触发后生成 occurrence 和 trigger，状态由 pending 到 running；重复下发不产生重复 occurrence；trigger 能关联到任务。
- 结果展示与保留：日历 Day 和 Week 展示 Succeeded、Failed、Skipped 与错误信息，可打开关联任务；刷新页面后结果仍在。
- AI Chat：新建会话走 POST `/api/tasks` 并轮询匹配新任务，会话列表选中；切换会话后加载对应 flow、消息时间线和选中样式变化。

## 技术栈选择

- 测试框架：沿用现有 Playwright Test 和 TypeScript，使用 `playwright.config.ts` 当前配置（`baseURL` 为 `http://127.0.0.1:5173`，仅启动前端 Vite，`locale` 为 `en-US`）。
- Mock 方式：扩展 `e2e/fixtures.ts` 的 `page.route("**/api/**")` auto fixture，不接真实后端、不改数据库。
- 断言方式：沿用现有 role 和 class 选择器、`waitForRequest`、`postDataJSON`、`expect.poll`，不引入新测试框架。

## 实现思路

先把测试点固化成 `e2e/TEST_POINTS.md`，再把当前无状态 mock 升级为内存状态机：定时任务侧维护 schedule、occurrence 和 calendar 视图，AI Chat 侧维护动态任务列表和会话 flow。页面请求经 fixture 拦截后读取或推进内存状态，测试再断言页面展示和请求载荷。这样既能覆盖“下发执行”和“结果存在”的关键节点，又保持用例稳定和可重复。

## 实现注意事项

- 当前 `fixtures.ts` 对未知 API 返回 `{}`，需为 `/api/schedules`、`/api/calendar`、`/api/tasks/:id/messages` 等补齐结构化返回。
- 现有 GET `/api/tasks` 只返回 `trigger-e2e-0001`；AI Chat 新建会话必须按 POST 返回的 `trigger.id` 动态追加任务，否则 `waitForTask()` 会超时。
- `/api/events` 已 mock 为 SSE `ready`，保持该行为，避免页面等待连接。
- 页面存在 10 秒轮询，使用 `expect.poll` 等待状态变化，避免固定 sleep；状态流转通过接口请求或可控 mock 状态推进。
- 不修改前端和后端生产代码，不改 `playwright.config.ts`，保持现有 4 个用例行为不变。

## 架构设计

- `e2e/fixtures.ts`：统一 mock 入口，负责路由分发和注入状态机。
- `e2e/mocks/schedule-state.ts`：维护定时任务、occurrence、trigger 和 calendar 结果，模拟 pending 到 running 再到 success 或 failed 的流转。
- `e2e/mocks/aichat-state.ts`：维护动态任务列表和每会话 flow，支撑新建会话与切换会话。
- `e2e/schedules.spec.ts`：定时任务创建、列表启停、下发执行和结果展示用例。
- `e2e/aichat.spec.ts`：AI Chat 新建会话和会话切换用例。

数据流：页面请求 → `page.route` 拦截 → 内存状态机更新或查询 → 返回结构化 mock 数据 → 页面渲染 → 测试断言。

## 目录结构

```
d:/my_git/opensuperagent/e2e/
├── TEST_POINTS.md                 # [NEW] 测试点清单。按创建规则、列表启停、下发执行、结果保留、AI Chat 分组记录场景、前置条件、操作和预期结果。
├── fixtures.ts                    # [MODIFY] 扩展自动 mock fixture：接入 schedule 和 aichat 状态机，补齐 schedules、calendar、messages、动态 tasks 等路由返回。
├── mocks/
│   ├── schedule-state.ts          # [NEW] 定时任务内存状态机。提供 schedule 增删改查、启停、Run now、occurrence 幂等预留、状态推进和 calendar 视图生成。
│   └── aichat-state.ts            # [NEW] AI Chat 内存状态机。提供按 trigger 创建任务、动态任务列表、会话 flow 构造和会话切换数据。
├── schedules.spec.ts              # [NEW] 定时任务 e2e。覆盖新建弹窗、Form 和 Cron 规则、预览、列表搜索过滤、启停、编辑删除、Run now、下发执行、结果展示与刷新保留。
└── aichat.spec.ts                 # [NEW] AI Chat e2e。覆盖进入页面、新建会话请求和选中、发送消息、切换会话、消息时间线和选中样式变化。
```

## Agent Extensions

### SubAgent

- **code-explorer**
- Purpose: 复核定时任务和 AI Chat 页面的真实选择器、API 路径和类型定义，确保测试点和 mock 契约与现有代码一致。
- Expected outcome: 输出确认后的选择器清单、请求载荷和响应结构，供 `TEST_POINTS.md` 与 mock fixture 落地。