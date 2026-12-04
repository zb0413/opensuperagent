---
name: tasks-backend-search-pagination-and-graph
overview: "将 #tasks 页面改为服务端搜索与分页，新增任务关联关系图页面（全部任务关系图 + 单任务上下游全链路），后端扩展查询与图数据 API，前端用 React Flow 以图标节点形式展示，并补充国际化、样式与测试。"
design:
  architecture:
    framework: react
    component: shadcn
  styleKeywords:
    - 数据密集型仪表盘
    - 精致浅色
    - 图标化节点
    - 流程图工作台
    - 微动效
  fontSystem:
    fontFamily: PingFang SC
    heading:
      size: 26px
      weight: 600
    subheading:
      size: 15px
      weight: 500
    body:
      size: 13px
      weight: 400
  colorSystem:
    primary:
      - "#2F6F62"
      - "#D48C74"
      - "#729C92"
    background:
      - "#FAFBF7"
      - "#FFFFFF"
      - "#F3F6F0"
    text:
      - "#2F322D"
      - "#6F726A"
      - "#FFFFFF"
    functional:
      - "#4E9A7A"
      - "#D9A441"
      - "#8B6FC0"
      - "#C0554D"
      - "#9AA09A"
todos:
  - id: repo-query
    content: Use [mcp:codegraph] 核验后扩展 TaskRepo：实现分页搜索 query 与全量图查询方法
    status: completed
  - id: api-endpoints
    content: Use [mcp:codegraph] 核验后新增 ConsoleView 读模型与 tasks 列表/图接口路由
    status: completed
    dependencies:
      - repo-query
  - id: backend-tests
    content: 补充 tasks-api 测试：搜索、分页、筛选、图上下游与参数校验
    status: completed
    dependencies:
      - api-endpoints
  - id: frontend-api-routing
    content: "扩展 api.ts 类型与请求方法，并在 App.tsx 接入 #taskGraph 路由"
    status: completed
  - id: tasks-page
    content: 改造 TasksPage 为后端搜索分页，新增分页控件与关系图入口
    status: completed
    dependencies:
      - frontend-api-routing
  - id: graph-page
    content: 新增 TaskGraphPage 与 TaskGraph 组件，图标节点展示全量/单任务关系
    status: completed
    dependencies:
      - frontend-api-routing
  - id: i18n-e2e
    content: 更新详情入口、国际化、样式及 e2e mock 与测试断言
    status: completed
    dependencies:
      - tasks-page
      - graph-page
      - backend-tests
---

## 用户原始需求

"#tasks 页面应采用后端搜索，分页显示，增加任务关联关系图的展示页面，单个任务任务关系图时显示该任务的上下游全部任务，所有任务关联关系图展示所有任务的关系，图标形式呈现"

## 产品概述

为 OpenSuperAgent 控制台的任务模块增加服务端搜索与分页浏览能力，并新增独立的任务关联关系图页面。关系图以图标节点卡片形式，直观呈现任务之间的上下游依赖链路。

## 核心功能

1. **后端搜索与分页**：`#tasks` 页的搜索词、状态标签、来源/Worker 筛选全部交由后端接口处理，返回分页任务与总数；前端支持翻页、调整每页条数、搜索防抖。
2. **全局任务关系图**：展示全部任务节点及其关联边，点击节点可打开对应任务详情面板。
3. **单任务上下游关系图**：指定任一任务，展示其全部上游祖先与下游后代任务（沿 `parentTaskId` 递归，含防环处理）。
4. **图表化呈现**：基于 React Flow 的自绘节点卡片，用 Phosphor 图标与状态色区分任务状态、Worker、来源，支持缩放、拖拽与适配视图。
5. **入口联动**：任务列表与详情面板提供"查看关系图"入口，支持 `#taskGraph` 与 `#taskGraph/<taskId>` 深链接。

## 技术栈选型

沿用现有项目栈，不引入新依赖：

- **前端**：React 19 + TypeScript + Vite + Tailwind CSS 4，`@xyflow/react` ^12.12.0（已有，用于关系图），`@phosphor-icons/react`（已有图标），`components/ui` 下的 shadcn 风格组件。
- **后端**：Node.js ≥22 + TypeScript + Prisma（SQLite/PostgreSQL 双 client），`node:test` + `tsx` 测试。
- **路由**：继续使用 hash 路由，不引入 react-router。

## 实现方案

**总体策略**：后端扩展 `GET /api/tasks` 为支持 `q/status/source/worker/offset/limit` 的服务端查询，并新增图数据接口；前端 `TasksPage` 改为受控数据请求 + 分页，新增 `TaskGraphPage` 用 React Flow 渲染关系图。

**关键决策与权衡**：

1. **查询下沉到仓储层**：在 `TaskRepo` 新增 `query()`，用 Prisma `where` 组合过滤条件，`skip/take` 分页，`count` 取总数。避免前端拉全量后过滤（原 `data.tasks.filter` 随任务增长线性劣化）。`source` 过滤因 Task 与 Trigger 无 Prisma relation，先用 `db.trigger.findMany({where:{source},select:{id:true}})` 取 trigger id 集合，再以 `originTriggerId in [...]` 过滤，避免 schema 变更。
2. **图在读模型层构建，零迁移**：复用已加载的任务列表，用 `Map<id, Task>` 建立邻接表，O(n) 构建节点与边；单任务视图用 BFS 向上（parentTaskId）+ 向下（children）递归，用 `visited` 集合防环。不新增数据库字段或索引。
3. **保持向后兼容**：`GET /api/tasks?traceId=...` 继续可用；响应在 `{ tasks }` 基础上**增量**增加 `total/offset/limit/counts`，旧调用方不受影响。
4. **深链接最小改动**：用 `#taskGraph/<taskId>` 子路径表达单任务视图，扩展 `initialPage()` 与 `navigate()` 的解析和白名单校验，不增加路由库。
5. **React Flow 复用**：`FlowCanvas.tsx` 已验证 `@xyflow/react` 用法（自定义 `nodeTypes`、`Handle`、`MarkerType`），关系图沿用同一套模式。

**性能与可靠性**：

- 分页后单次请求负载从 O(n) 降为 O(pageSize)；数据库利用现有 `traceId`、`parentTaskId` 索引。
- 文本搜索使用 Prisma `contains`（SQLite 默认 ASCII 不区分大小写；PostgreSQL 需按 dialect 处理大小写），`objective` 无索引，属全表扫描瓶颈，需在说明中标注为已知限制；任务量增长后可加索引或全文检索。
- 图查询单次加载全部任务，复杂度 O(n) 时间 / O(n) 空间；`limit` 上限（如 100，可配）防止过大请求。

## 实现注意事项

1. **路由顺序**：`GET /api/tasks/graph`、`GET /api/tasks/:id/graph` 必须注册在通用 `GET /api/tasks/:id` 正则（server.ts L341）**之前**，否则 `/graph` 被当成任务 id。
2. **参数校验**：参照 `/api/messages` 的 `offset` 校验（server.ts L268-280），`offset/limit` 必须是非负安全整数，`limit` 设上限；非法值返回 400。
3. **任务视图字段对齐**：任务列表依赖 `task.source` 与 `task.runCount`（`TaskList.tsx` L46-58），分页接口需复用 `console-view.ts` L38-46 的 enrich 逻辑（triggers 补 source、session run count 补 runCount），避免批量 N+1——用 `Promise.all` 批量取 triggers。
4. **e2e 同步**：`e2e/fixtures.ts` L191-196 的 mock 目前忽略查询参数直接返回全部任务；改为后端搜索后，必须让 mock 实现相同过滤语义，否则 `e2e/app.spec.ts` L35-40 的搜索断言会失败。
5. **双语言**：新增 i18n 键必须同时写入 `zh.ts` 与 `en.ts`。
6. **向后兼容**：不改动 `Overview.tasks` 与 `api.flow()` 等现有数据流；关系图为新增页面，不重构 `FlowCanvas`。

## 架构设计

```mermaid
flowchart TB
  subgraph Frontend
    TP[TasksPage<br/>搜索/筛选/分页状态] -->|api.taskList params| API[api.ts]
    TGP[TaskGraphPage<br/>路由 #taskGraph[/id]] -->|api.taskGraph / taskGraphFor| API
    API --> TG[TaskGraph 组件<br/>React Flow 节点卡片]
    TG --> DP[DetailPanel 任务详情]
    DET[Details.tsx 血缘区] -->|查看关系图入口| TGP
  end
  subgraph Backend
    SRV[server.ts 路由层] --> CV[ConsoleView 读模型]
    CV --> TR[TaskRepo.query / graph]
    TR --> DB[(Prisma SQLite/PostgreSQL)]
    CV -->|批量 triggers| DB
  end
  API -->|HTTP GET| SRV
```

## 目录结构

```
d:/my_git/opensuperagent/
├── backend/
│   ├── src/
│   │   ├── storage/repos/tasks.ts        # [MODIFY] 新增 query(filter) 分页搜索方法（where: status/q/originTriggerId/definition，skip/take + count）与 listAllForGraph()；复用 mapTask。
│   │   ├── api/console-view.ts           # [MODIFY] 新增 taskList(params) 返回 {tasks,total,offset,limit,counts}（复用 source/runCount enrich）；新增 taskGraph(taskId?) 返回 {nodes,edges,focusId}，构建邻接表与祖先/后代 BFS。
│   │   └── api/server.ts                 # [MODIFY] 扩展 GET /api/tasks 解析 q/status/source/worker/offset/limit 并校验；在通用 :id 路由前注册 GET /api/tasks/graph 与 GET /api/tasks/:id/graph。
│   └── test/tasks-api.test.ts            # [MODIFY] 新增 GET 列表测试：搜索命中/分页边界/状态映射（open/failed）/来源与 Worker 过滤/图接口全量与单任务上下游/非法参数 400。
├── frontend/
│   ├── src/
│   │   ├── api.ts                        # [MODIFY] 新增 TaskPageParams、TaskPage、TaskGraphNode/Edge、TaskGraphData 类型与 api.taskList()、api.taskGraph()、api.taskGraphFor(id)。
│   │   ├── App.tsx                       # [MODIFY] Page 联合类型与 pages 增加 taskGraph；initialPage/navigate 支持 #taskGraph 与 #taskGraph/<id>；渲染 TaskGraphPage；DetailPanel 传 onGraph。
│   │   ├── pages/TasksPage.tsx           # [MODIFY] 移除本地 filter，改为 useEffect 调用 api.taskList（搜索防抖 250-300ms），工具栏保留，页脚增加分页控件与总数显示，增加"全部关系图"入口。
│   │   ├── pages/TaskGraphPage.tsx       # [NEW] 关系图页面：标题、视图切换（全部/单任务搜索）、加载/空态、嵌入 TaskGraph、节点点击联动详情。
│   │   ├── components/TaskGraph.tsx      # [NEW] React Flow 关系图：自定义 TaskNode（图标+状态色+Worker+截断目标），边按 parent/source/trace 关系着色标注，fitView/Controls/Background，传入 focusId 时高亮聚焦任务。
│   │   ├── components/Details.tsx        # [MODIFY] 血缘区（L404-431）增加"查看关系图"按钮，调用 onGraph(task.id)。
│   │   ├── locales/zh.ts                 # [MODIFY] 新增 tasks.graph*、pagination.*、graph.* 中文键。
│   │   ├── locales/en.ts                 # [MODIFY] 新增对应英文键。
│   │   └── styles.css                    # [MODIFY] 复用/补充 .pagination、.task-graph-canvas、.graph-node、.graph-legend 及响应式样式。
├── e2e/
│   ├── fixtures.ts                       # [MODIFY] mock GET /api/tasks 实现 q/status/source/worker/offset/limit 过滤；新增 /api/tasks/graph 与 /api/tasks/:id/graph 的 mock 数据（含父子链）。
│   └── app.spec.ts                       # [MODIFY] 保持原搜索断言通过，新增分页与关系图页面基础交互断言。
```

## 关键代码结构

```ts
// 后端/前端共用契约（示意）
interface TaskPageParams {
  q?: string; status?: string; source?: string; worker?: string;
  offset: number; limit: number;
}
interface TaskPage<T> {
  tasks: T[]; total: number; offset: number; limit: number;
  counts: Record<string, number>; // all/open/waiting/completed/failed
}
interface TaskGraphData {
  nodes: Array<{ id: string; task: TaskView; depth: number }>;
  edges: Array<{ id: string; source: string; target: string; kind: "parent" | "source" | "trace" }>;
  focusId: string | null;
}
```

## 设计风格

延续控制台现有的浅色、精致、低饱和数据密集型风格（暖白底、细边框、紧凑信息密度），新增关系图页面采用"流程图工作台"布局，强调可读性与可操作性。

## 页面与区块规划

### 任务关系图页（新增，最多 1 个新页面）

1. **顶部导航区**：复用现有 topbar 与侧边栏，`任务关系图` 作为 workspace 分组新条目，选中态高亮。
2. **页头区块**：eyebrow `TASK RELATIONS`，大标题"任务关系图谱"，副标题说明全量/单任务两种视图，右侧提供"返回任务列表"按钮。
3. **工具栏区块**：视图切换（全部任务 / 单任务上下游）、单任务搜索下拉（输入 ID 或目标关键词）、图例开关；紧凑一行布局。
4. **图谱画布区块**：React Flow 画布占主体（最小高度 60vh），节点为圆角卡片，顶部 Phosphor 图标 + 状态色点，中部任务目标（两行截断）+ 短 ID，底部 Worker 标签与来源图标；边为平滑曲线带箭头，`parent` 关系实线绿、`source/trace` 关系虚线灰，聚焦节点描边加粗并轻微高亮。
5. **图例与提示区块**：画布左下角图例（上游/下游/同链路），右下角操作提示（滚轮缩放、拖拽平移、适配视图）。
6. **底部区块**：复用全局 footer 显示更新时间；节点点击从右侧滑出 DetailPanel。

### 任务列表页（改造）

- **工具栏**：搜索框输入防抖，来源/Worker 筛选触发后端请求，右侧新增"关系图"图标按钮。
- **页脚**：左侧"显示 X / 总数 个任务"，右侧分页器（上一页/页码/下一页 + 每页条数下拉），复用已有 `.pagination` 样式。

## 交互与动效

- 搜索防抖 250-300ms，请求中搜索框显示细微 loading；切换筛选自动回到第 1 页。
- 关系图节点 hover 抬升阴影与边框色变化，点击后 DetailPanel 从右侧滑入；画布支持 fitView、缩放、拖拽。
- 空态与错误态提供明确文案与重试入口。

## Agent Extensions

### MCP

- **codegraph**
- Purpose: 修改前核验 `TaskRepo`、`ConsoleView`、`server.ts` 中待改符号的当前签名与调用路径，避免基于陈旧行号编辑。
- Expected outcome: 确认 `query()` 插入位置、图路由注册顺序及 `api.tasks()` 全部调用点，输出符号级差异清单。