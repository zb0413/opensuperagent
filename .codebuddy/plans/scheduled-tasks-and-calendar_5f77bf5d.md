---
name: scheduled-tasks-and-calendar
overview: 全栈实现定时任务配置页与日历页：新增后端调度器、持久化模型与 REST API，前端支持表单/Cron 两种定时规则，触发时复用现有任务入口由 Router 自动选择 Worker；日历按日展示预计执行时间与执行状态，按周展示“成功/失败/计划总数”。
design:
  architecture:
    framework: react
    component: shadcn
  styleKeywords:
    - 现代工作台
    - 暖陶土强调色
    - 卡片化
    - 高信息密度
    - 状态色清晰
    - 轻量微动效
  fontSystem:
    fontFamily: PingFang SC
    heading:
      size: 18px
      weight: 600
    subheading:
      size: 14px
      weight: 600
    body:
      size: 13px
      weight: 400
  colorSystem:
    primary:
      - "#C3694E"
      - "#B0553D"
      - "#EADBD4"
    background:
      - "#FFFFFF"
      - "#F7F7F5"
      - "#F3F4F3"
    text:
      - "#272C29"
      - "#303733"
      - "#7A817D"
    functional:
      - "#2E7D5B"
      - "#B9483E"
      - "#C9822E"
      - "#3B6FB6"
      - "#E7E9E7"
todos:
  - id: schedule-schema
    content: 扩展双端 Prisma 模型与迁移，新增定时任务和执行记录
    status: completed
  - id: scheduler-runtime
    content: 实现规则编译、Cron 展开、调度器幂等触发与生命周期
    status: completed
    dependencies:
      - schedule-schema
  - id: schedule-api
    content: 新增定时任务 CRUD、立即执行与日历查询 REST API
    status: completed
    dependencies:
      - schedule-schema
      - scheduler-runtime
  - id: schedules-page
    content: 新增前端类型、定时任务配置页与路由中英文案
    status: completed
    dependencies:
      - schedule-api
  - id: calendar-page
    content: 新增日历日/周视图组件并接入样式与文案
    status: completed
    dependencies:
      - schedule-api
  - id: schedule-tests
    content: 补充规则展开、幂等触发与日历聚合测试
    status: completed
    dependencies:
      - scheduler-runtime
      - schedule-api
  - id: verify-build
    content: 运行 typecheck、lint、build 与测试完成验收
    status: completed
    dependencies:
      - schedules-page
      - calendar-page
      - schedule-tests
---

## 产品概述

在现有控制台新增“定时任务”和“任务日历”两个页面。定时任务用于配置周期性任务描述与触发规则；任务日历用于按日查看每个计划任务的执行时间与执行状态，按周查看每日任务执行统计。

## 核心功能

- 定时任务配置：支持名称、任务描述、启用状态；可在表单模式（每天/每周固定时间、每隔 N 分钟）与 Cron 模式之间切换，并预览未来执行时间。
- 任务管理：支持新建、编辑、启用/停用、删除、立即执行一次；列表展示规则摘要、下次执行时间与执行统计。
- 定时触发：到达计划时间后按任务描述创建任务，由现有任务分配机制选择执行角色；同一计划时间只触发一次。
- 日历日视图：以时间轴展示当天每个定时任务，包括预计执行时间、任务名称、执行状态（待执行/执行中/成功/失败）和关联结果。
- 日历周视图：按天展示统计芯片，格式为“成功/失败/计划总数”，例如 10/2/100 表示成功 10 次、失败 2 次、计划 100 次；支持前后周切换。
- 状态口径：计划总数由规则在该日展开得到；成功/失败来自已完成任务；未完成任务显示为待执行或执行中。

## 技术栈选择

- 后端沿用 Node.js 22 + TypeScript + Prisma + SQLite/PostgreSQL 双 provider；新增轻量 `cron-parser` 依赖，仅用于 Cron 校验与时间展开，避免自研 Cron 解析器。
- 前端沿用 React 19 + TypeScript + Vite + Tailwind CSS v4 + shadcn/Radix 组件；日历网格手写实现，不新增前端日期库，避免为两种视图引入额外依赖。
- 测试沿用 `node:test` + `tsx`，校验沿用 `tsc`、`oxlint`、`vite build`。

## 实现思路

表单模式在保存时编译为标准 Cron 表达式，和 Cron 模式共用同一套展开、校验与调度逻辑，减少重复代码。调度器采用进程内 `setInterval().unref()` 周期扫描，按规则展开临近时间点并以数据库唯一键保证幂等；触发时复用现有任务入口，由 Router 自动选择 Worker。

### 性能与可靠性

- 调度扫描复杂度约为 O(启用任务数)；日历展开按请求范围限制为单日/七日，单次最多展开 5000 个时间点，超出时按分页返回。
- 展开结果按 UTC ISO 存储，规则携带 IANA 时区；前端按所选时区展示，周视图以周一为起点。
- 幂等通过 `唯一(scheduleId, scheduledAt)` 与 `唯一(source, externalId)` 双重约束保证；进程重启或重复扫描不会产生重复任务。
- 使用 `(scheduleId, scheduledAt, status, taskId)` 记录触发链；通过 `originTriggerId` 关联任务最终状态并回写成功/失败。

### 技术决策

- 不引入完整调度框架：现有项目已有进程内定时器模式，轻量 Cron 展开足够覆盖需求且保持部署方式不变。
- 不把日程数据塞入 `Overview`：两个页面按需请求日历接口，避免 5 秒轮询的 overview 响应膨胀。
- 删除采用归档而非硬删除：保留历史执行记录，避免日历历史数据丢失。

## 实现注意事项

- 新增 API 路由插入 `backend/src/api/server.ts` 的 404 fallback 前，继续复用 `authorize()`、同源写校验和 JSON 请求约束。
- 触发入口新增 `App.submitScheduled()`，复用 `Ingress.accept()` 与 `pump()`；不要直接调用 Router 内部工具，以免破坏现有任务链路。
- 调度器启动/停止接入 `App.start()` / `App.stop()`，沿用 `unref()` 与 `clearInterval()`，避免阻塞进程退出。
- 日志沿用 `console.*` 风格并使用 `[scheduler]` 前缀，仅记录 scheduleId、计划时间、状态与错误摘要，不输出任务正文。
- 变更均为新增式，不改变现有 `/api/tasks`、任务列表与 Router 行为。

## 架构设计

```mermaid
flowchart LR
  UI[定时任务页/任务日历页] --> API[REST API]
  API --> Store[(Prisma 存储)]
  API --> Scheduler[调度器]
  Scheduler --> Rules[规则编译与展开]
  Scheduler --> Ingress[任务入口]
  Ingress --> Router[Router 自动选择 Worker]
  Router --> Task[任务执行]
  Task --> Store
  Store --> API
```

## 目录结构

```text
project-root/
├── package.json                                  # [MODIFY] 根依赖新增 cron-parser，保持与后端包声明一致。
├── backend/
│   ├── package.json                              # [MODIFY] 后端依赖新增 cron-parser。
│   ├── prisma/
│   │   ├── sqlite/schema.prisma                  # [MODIFY] 新增 ScheduledTask、ScheduleOccurrence 模型与索引。
│   │   ├── postgresql/schema.prisma              # [MODIFY] 同步新增模型、索引与唯一约束。
│   │   ├── sqlite/migrations/<timestamp>_scheduled_tasks/migration.sql      # [NEW] SQLite 建表与索引迁移。
│   │   └── postgresql/migrations/<timestamp>_scheduled_tasks/migration.sql  # [NEW] PostgreSQL 对应迁移。
│   ├── src/
│   │   ├── generated/prisma-sqlite/              # [REGENERATE] 执行 prisma:generate 后更新生成客户端。
│   │   ├── generated/prisma-postgresql/          # [REGENERATE] 执行 prisma:generate 后更新生成客户端。
│   │   ├── scheduler/
│   │   │   ├── schedule-rules.ts                 # [NEW] 表单规则编译为 Cron、Cron 校验、时间展开、下次执行预览。
│   │   │   └── index.ts                          # [NEW] Scheduler 服务：扫描、占位、触发、状态回写、停止清理。
│   │   ├── channels/scheduled.ts                 # [NEW] 定时入口封装，生成 schedule 来源的 trigger 与外部 ID。
│   │   ├── storage/
│   │   │   ├── repos/schedules.ts                # [NEW] 定时任务与执行记录仓储：CRUD、待触发查询、按 trigger 查任务。
│   │   │   └── index.ts                          # [MODIFY] 暴露 store.schedules 与 store.scheduleOccurrences。
│   │   ├── app.ts                                # [MODIFY] 实例化 Scheduler，新增 submitScheduled，接入 start/stop。
│   │   ├── api/server.ts                         # [MODIFY] 新增定时任务 CRUD、启停、立即执行、日历查询路由。
│   │   └── types.ts                              # [MODIFY] 新增定时任务与日历相关后端类型。
│   └── test/
│       ├── schedule-rules.test.ts                # [NEW] 表单/Cron 展开、时区、非法表达式测试。
│       ├── scheduler.test.ts                     # [NEW] 幂等触发、失败重试、任务状态回写测试。
│       └── schedule-api.test.ts                  # [NEW] CRUD、启停与日历聚合接口测试。
└── frontend/
    ├── src/
    │   ├── api.ts                                # [MODIFY] 新增类型与 schedule/calendar API 方法，复用 req<T>()。
    │   ├── App.tsx                               # [MODIFY] Page 类型、导航项、hash 路由与页面渲染分支。
    │   ├── pages/
    │   │   ├── SchedulesPage.tsx                 # [NEW] 定时任务列表、统计、工具栏与新建/编辑入口。
    │   │   └── CalendarPage.tsx                  # [NEW] 日/周切换、日期导航、视图容器与图例。
    │   ├── components/
    │   │   ├── ScheduleEditorDialog.tsx          # [NEW] 表单/Cron 模式切换、字段校验、未来执行时间预览。
    │   │   ├── CalendarDayTimeline.tsx           # [NEW] 日视图时间轴、执行状态徽标与任务详情入口。
    │   │   └── CalendarWeekGrid.tsx              # [NEW] 周视图 7 日网格与“成功/失败/计划总数”统计芯片。
    │   ├── locales/en.ts                         # [MODIFY] 新增 nav、定时任务、日历视图英文文案。
    │   ├── locales/zh.ts                         # [MODIFY] 新增对应中文文案，保持 key 对齐。
    │   └── styles.css                            # [MODIFY] 新增列表徽标、时间轴、周网格与统计芯片样式。
    └── package.json                              # [UNCHANGED] 不新增前端依赖。
```

## 关键数据结构

```ts
interface ScheduleRuleInput {
  mode: "form" | "cron";
  timeZone: string;
  cron?: string;
  form?: {
    kind: "daily" | "weekly" | "interval";
    atTime?: string;
    weekdays?: number[];
    everyMinutes?: number;
  };
}

interface ScheduleView {
  id: string;
  name: string;
  prompt: string;
  enabled: boolean;
  rule: ScheduleRuleInput;
  nextRunAt: string | null;
  createdAt: string;
  updatedAt: string;
}

type CalendarResponse =
  | {
      view: "day";
      date: string;
      timeZone: string;
      occurrences: {
        scheduleId: string;
        scheduleName: string;
        scheduledAt: string;
        status: "pending" | "running" | "success" | "failed" | "skipped";
        taskId: string | null;
        error: string | null;
      }[];
    }
  | {
      view: "week";
      startDate: string;
      timeZone: string;
      days: {
        date: string;
        success: number;
        failed: number;
        planned: number;
      }[];
    };
```

## 设计方向

沿用控制台现有浅色工作台风格，使用暖陶土强调色、白色卡片、细边框与紧凑信息密度。新页面保持全局顶栏和侧边导航不变，页面内部以清晰状态色和轻量动效突出调度状态。

## 页面一：定时任务配置页

1. 标题区：页面标题、说明、“新建定时任务”主按钮与启用数量徽标。
2. 概览区：启用任务数、今日计划次数、今日成功/失败、下次执行时间四项统计卡。
3. 工具栏区：搜索、状态筛选、规则类型筛选与刷新按钮。
4. 任务列表区：表格化卡片展示名称、任务描述摘要、规则摘要、下次执行、状态开关与操作菜单。
5. 编辑弹窗：表单/Cron 分段切换、字段校验提示、未来 5 次执行时间预览与保存操作。

## 页面二：任务日历页

1. 标题区：页面标题、时区说明与今日统计摘要。
2. 视图控制区：日/周分段切换、上一日/下一日或上一周/下一周导航、回到今天按钮。
3. 日视图区：按时间排序的时间轴卡片，展示预计时间、任务名、状态徽标、关联任务与失败原因摘要。
4. 周视图区：7 列日历网格，每格显示日期与“成功/失败/计划总数”芯片，点击日期进入日视图。
5. 详情侧栏：选中任务或日期后展示执行记录列表、状态图例与快捷跳转定时任务配置。