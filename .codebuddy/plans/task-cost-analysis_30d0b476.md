---
name: task-cost-analysis
overview: 端到端新增任务成本分析：确定性统计 token 消耗与可配置单价费用估算，再由 LLM 归因并给出优化建议，与现有「时间分析」对齐（tasks 模块 + 存储/迁移 + API + 前端弹窗）。
design:
  architecture:
    framework: react
    component: shadcn
  styleKeywords:
    - 清爽实用
    - 浅色纸感
    - 细边框卡片
    - 轻量微动效
  fontSystem:
    fontFamily: PingFang SC
    heading:
      size: 18px
      weight: 600
    subheading:
      size: 12px
      weight: 600
    body:
      size: 12px
      weight: 400
  colorSystem:
    primary:
      - "#c3694e"
      - "#2f3a31"
    background:
      - "#fcfdfa"
      - "#fafbf8"
      - "#ffffff"
    text:
      - "#2f3a31"
      - "#454b46"
      - "#6f726a"
    functional:
      - "#a4553d"
      - "#e7ebe1"
      - "#e2e6dc"
todos:
  - id: pricing-config
    content: Use [mcp:codegraph] to verify config wiring, then add cost_pricing schema and example
    status: completed
  - id: cost-stats-service
    content: Implement deterministic token/cost stats and CostAnalysisService in tasks/
    status: completed
    dependencies:
      - pricing-config
  - id: cost-storage
    content: Add TaskCostAnalysis schemas, migrations, generated clients, repo and Store field
    status: completed
  - id: app-api-wiring
    content: Wire CostAnalysisService in app.ts and cost-analysis endpoints in API server
    status: completed
    dependencies:
      - cost-stats-service
      - cost-storage
  - id: frontend-cost-ui
    content: Add cost analysis dialog, API client, TaskList action, i18n and styles
    status: completed
    dependencies:
      - app-api-wiring
  - id: tests-verify
    content: Add cost unit tests and run typecheck plus test suite
    status: completed
    dependencies:
      - cost-stats-service
      - frontend-cost-ui
---

## 问题描述
点击任务列表中的「成本分析」按钮后，弹窗报错 `not found`。

## 原因定位
- 运行中的后端 dev 进程启动于 2026/12/25 08:22:11，早于成本分析代码写入时间（约 09:16），因此路由表仍是旧版本，没有 `POST /api/tasks/:id/cost-analysis` 和 `GET /api/tasks/:id/cost-analyses`；前端 Vite HMR 已热更新，所以按钮可见、但请求落到 `backend/src/api/server.ts` 末尾的 `404 { error: "not found" }` 兜底。
- 实测：对真实任务 `task_d53b44aa0c69453d`，`GET .../timing-analyses` 返回 200，`GET .../cost-analyses` 返回 404。
- `backend/dist` 为 2026/12/22 的旧构建产物，也不含新路由，直接 `npm start` 同样会 404。

## 目标
重启后端使新路由与数据库迁移生效，并验证成本分析接口与前端弹窗可用；同步刷新构建产物，避免非 dev 启动再次出现该错误。


## 技术方案
无需新增或修改业务代码，属于运行环境刷新与验证：

1. **重启后端 dev 进程**
   - 停止当前根目录 `npm run dev` 进程树（PID 24828/24912 及其子进程 12908/32992、22448），Windows 下用 `taskkill /PID <pid> /T /F`。
   - 执行 `npm run dev`（会加载 `.env.local`，启动 `npm --prefix backend run dev -- serve` 与 `npm --prefix frontend run dev`），等待 `http://127.0.0.1:7420/health` 返回 `{"ok":true}`。
   - 进程启动时 `Store.open` 调用 `migrate()`（`prisma migrate deploy`），自动应用 `backend/prisma/sqlite/migrations/20260101000013_task_cost_analyses/migration.sql`，创建 `task_cost_analyses` 表。

2. **接口与数据验证**
   - 使用 `/api/overview` 获取真实任务 ID，请求 `GET /api/tasks/:id/cost-analyses` 应返回 `200 {"analyses":[]}`。
   - 请求 `POST /api/tasks/:id/cost-analysis`（`{"includeTrace":false}`）应返回 200 并持久化记录；再次 GET 可查到历史。
   - 检查 SQLite 中 `task_cost_analyses` 表存在。

3. **刷新构建产物（面向 `npm start` / 静态部署）**
   - 在 `backend/` 执行 `npm run build`（包含 `prisma:generate` + `tsc` + 复制 `generated`）以更新 `backend/dist`。
   - 如需让后端静态托管的前端也包含成本分析入口，在 `frontend/` 执行 `npm run build` 并同步到 `backend/dist/frontend`（dev 模式使用 Vite，无需此步即可看到新 UI）。

## 执行注意
- 使用 `backend/config.yaml` 中 `console.listen: 127.0.0.1:7420` 作为验证地址；环境变量 `DEFAULT_AGENT_TYPE` 由根目录 `.env.local` 提供，`npm run dev` 会自动加载。
- 不改动工作区中已有的未提交改动（triage / config / autoRetry 等）。
- 若重启后仍报 404，检查 7420 端口是否有残留的旧后端进程占用（`Get-NetTCPConnection -LocalPort 7420`），先清理再启动。

