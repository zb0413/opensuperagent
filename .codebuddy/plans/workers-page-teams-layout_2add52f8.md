---
name: workers-page-teams-layout
overview: 将 `/#workers` 页面改为左侧 teams 列表、右侧 workers 卡片的两栏布局：选中 team 即筛选 workers，并提供“全部”与“未分配”入口；需为 overview API 增加 teams 数据并补充前端类型、文案与样式。
design:
  architecture:
    framework: react
    component: shadcn
  styleKeywords:
    - Minimalism
    - Enterprise
    - Two-column
    - Card-based
    - Soft shadows
    - Responsive
  fontSystem:
    fontFamily: PingFang SC
    heading:
      size: 26px
      weight: 600
    subheading:
      size: 13px
      weight: 600
    body:
      size: 12px
      weight: 400
  colorSystem:
    primary:
      - "#C3694E"
      - "#B05A41"
    background:
      - "#FFFFFF"
      - "#F8F9F7"
      - "#FBFCFA"
    text:
      - "#272C29"
      - "#6E726F"
      - "#FFFFFF"
    functional:
      - "#2F7D5B"
      - "#B9483E"
      - "#C9822E"
      - "#4F7196"
todos:
  - id: expose-teams-api
    content: 在 ConsoleView.overview 返回脱敏 teams 数据
    status: completed
  - id: add-teamview-types
    content: 补充 TeamView 类型并更新 e2e fixture
    status: completed
    dependencies:
      - expose-teams-api
  - id: build-workers-page
    content: 新增 WorkersPage 两栏筛选组件
    status: completed
    dependencies:
      - add-teamview-types
  - id: wire-workers-page
    content: 在 App.tsx 接入 WorkersPage
    status: completed
    dependencies:
      - build-workers-page
  - id: style-workers-page
    content: 补充 workers 文案与响应式样式
    status: completed
    dependencies:
      - build-workers-page
  - id: add-workers-e2e
    content: 补充 Workers 页面 e2e 用例
    status: completed
    dependencies:
      - wire-workers-page
  - id: verify-workers-change
    content: 运行构建、lint 和 e2e 验证
    status: completed
    dependencies:
      - style-workers-page
      - add-workers-e2e
---

## 用户要求

将 `/#workers` 页面改为左侧 Teams 列表、右侧 Workers 展示的两栏页面。

## 产品概述

页面顶部保留当前标题、总数信息和说明。主体左侧展示团队导航，右侧展示当前选择范围内的 Worker 卡片。点击左侧团队即筛选右侧 Workers，默认展示全部 Workers，并提供“未分配”入口查看不属于任何团队的 Worker。

## 核心功能

- 左侧列出“全部”、各 Team，以及“未分配”。
- Team 项展示 id、描述、triage 标记和可用 Worker 数量，选中态清晰可见。
- 默认选中“全部”；点击 Team 后右侧只显示该 Team 的 Workers。
- 点击“未分配”后右侧只显示未被任何 Team 引用的 Worker 定义。
- 右侧复用现有 Worker 卡片，保留模型、工具权限、Skills、任务数和点击打开详情的行为。
- 窄屏下两栏改为上下堆叠，Worker 卡片网格保持响应式。

## 技术栈

- 前端：React 19 + TypeScript + Vite，沿用现有 `styles.css` 手工样式、`components/ui` 基础组件和 Phosphor 图标。
- 后端：Node.js + TypeScript，沿用 `ConsoleView` 提供的 overview read model 和 `GET /api/overview`。
- 状态：页面本地 `useState` 保存选中团队，`useMemo` 计算筛选结果；不引入新依赖。
- 路由：继续使用现有 hash 路由，`workers` 路由已注册，无需调整。

## 实现思路

- 后端在 `ConsoleView.overview()` 返回值中增加 `teams`，数据来自 `app.config.teams`，只暴露 `id / description / triage / workers`，剔除 `root` 绝对路径。
- 前端 `Overview` 增加 `TeamView` 类型。前端和后端同仓库部署，字段设为必填；同步更新 e2e fixture，让类型检查覆盖契约变更。
- 将 Workers 页面从 `App.tsx` 内联 JSX 抽取为 `frontend/src/pages/WorkersPage.tsx`，与其他页面组件保持一致；`App.tsx` 通过 lazy import 渲染并传入 `data` 和 `openWorker`。
- Workers 页面以 `data.teams` 和 `data.definitions` 为输入：
- 全部：按现有 `data.definitions` 顺序展示所有定义。
- Team：按 `team.workers` 顺序展示仍能匹配到启用定义的 Worker，忽略已删除或停用的 id。
- 未分配：展示未被任何 `team.workers` 引用的定义。
- Team 数量显示可用定义数量，而不是 YAML 中可能失效的 id 数量。
- 右侧保留现有 `.worker-card` 结构和 `openWorker(id)` 行为，避免影响详情面板。
- 性能：每次 overview 轮询后筛选复杂度为 `O(T + W)`，其中 `T` 为团队数、`W` 为 Worker 定义数；`useMemo` 依赖 `data.teams`、`data.definitions` 和选中项，避免无关渲染重复过滤。后端映射团队为一次线性转换，无 N+1 查询。
- 技术债控制：不重写 Worker 卡片，不改动其他页面逻辑；页面状态局部化，便于后续扩展搜索、排序或团队详情。

## Implementation Notes

- `app.config.teams` 由 `backend/src/config.ts` 加载 `teams_dir` 得到，后端不要返回 `TeamSpec.root`，避免泄露本地绝对路径。
- 团队 description 来自 `team.yml`，可使用现有 `tr(team.description)` 机制；未配置翻译时回退原文。
- 若刷新后当前选中的 Team 消失，派生逻辑应回退到“全部”，避免右侧空白。
- 工作区已有上一轮 overview 架构图相关未提交改动；本次只做增量修改，不覆盖 `FlowCanvas.tsx`、locale 和 CSS 中已有内容。
- 不新增日志；无敏感信息输出。
- 验证命令：
- `cd frontend && npm run build`
- `cd frontend && npm run lint`
- `cd .. && npx playwright test e2e/app.spec.ts e2e/workers.spec.ts`

## Architecture Design

- 数据流：`GET /api/overview` → `ConsoleView.overview()` → `Overview.teams / definitions` → `WorkersPage`。
- 页面内部：`selectedTeam` → `visibleDefinitions` → Worker 卡片网格 → `openWorker(id)` → 详情面板。
- 不新增路由、不新增全局状态、不新增 API 端点；只在既有 overview 响应上增加 teams 字段。

## Directory Structure

本次改动在现有 overview API 上补充 teams 数据，并将 Workers 页面抽成独立组件，新增两栏筛选 UI 和响应式样式。

```text
d:/my_git/opensuperagent/
├── backend/
│   └── src/
│       └── api/
│           └── console-view.ts  # [MODIFY] 在 overview() 返回对象中加入 teams；从 app.config.teams 映射 id、description、triage、workers，过滤 root 字段。
├── frontend/
│   └── src/
│       ├── api.ts              # [MODIFY] 新增 TeamView 接口，并在 Overview 中加入 teams 字段，对齐后端 API 契约。
│       ├── App.tsx             # [MODIFY] 删除内联 Workers 页面 JSX；lazy import WorkersPage 并在 page === "workers" 时传入 data 与 onWorker。
│       ├── pages/
│       │   └── WorkersPage.tsx # [NEW] Workers 页面组件。实现左侧全部/Teams/未分配列表、选中态、筛选逻辑、右侧 Worker 卡片网格和空状态；复用 PageHeading、SectionTitle、EmptyState 与现有 worker-card 结构。
│       ├── locales/
│       │   ├── en.ts           # [MODIFY] 增加 workers.teams、workers.all、workers.unassigned、workers.triage、workers.listTitle、workers.filteredEmpty 等英文文案。
│       │   └── zh.ts           # [MODIFY] 增加对应中文文案。
│       └── styles.css          # [MODIFY] 新增 .workers-layout、.team-rail、.team-item、.workers-content 等两栏样式；补充选中态和响应式堆叠规则，保留并复用 .worker-card、.architecture-note。
└── e2e/
    ├── fixtures.ts             # [MODIFY] 为 overviewFixture 增加 teams 示例，满足 Overview 新字段并支撑 Workers 页面测试。
    └── workers.spec.ts         # [NEW] 验证 Workers 页面两栏结构、默认全部、选择 Team 筛选、未分配筛选以及卡片点击打开详情。
```

## 设计风格

沿用当前工作台的简约企业风格，以白底、细边框、低饱和辅色和轻阴影为主。页面保持克制的信息密度，通过左侧固定的团队导航和右侧卡片网格形成清晰的主次关系。

## 页面规划

本任务只改 `/#workers` 一个页面，沿用现有顶栏和侧边导航，不新增底部导航。

## 区块设计

- **页面标题区**：保留 WORKERS eyebrow、标题、说明和总数标签，明确页面身份与整体规模。
- **左侧团队导航**：独立面板列出“全部”、各 Team 和“未分配”；选中项使用浅橙背景和左侧色条强调。
- **右侧列表头**：显示当前范围的标题和 Worker 数量，让用户立即知道筛选结果。
- **Worker 卡片网格**：复用现有卡片展示角色、模型、权限、Skills 与任务状态，支持点击打开详情。
- **底部说明区**：保留 architecture-note，说明定义快照与隔离执行机制，避免信息丢失。

## 交互与响应

桌面端采用左窄右宽两栏；中等宽度缩小左栏；窄屏改为上下堆叠，团队列表横向或纵向可滚动，卡片网格降为单列。悬停卡片和团队项提供轻微背景与边框反馈。