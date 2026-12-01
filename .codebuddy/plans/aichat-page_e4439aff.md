---
name: aichat-page
overview: 新增 AIChat 三栏页面：左侧复用 Task 作为会话历史，中间展示会话消息与响应并可发送跟进消息，右侧通过新增后端接口展示工作区文件变更与成果物内容。
design:
  architecture:
    framework: react
    component: shadcn
  styleKeywords:
    - Glassmorphism
    - Dark workspace
    - Premium console
    - Focused three-column layout
    - Subtle neon accents
  fontSystem:
    fontFamily: PingFang SC
    heading:
      size: 28px
      weight: 600
    subheading:
      size: 16px
      weight: 600
    body:
      size: 14px
      weight: 400
  colorSystem:
    primary:
      - "#6C7BFF"
      - "#8B5CF6"
      - "#22D3EE"
    background:
      - "#0B1020"
      - "#111A2F"
      - "#151F38"
      - "#1B2742"
    text:
      - "#F7FAFF"
      - "#C6D2E8"
      - "#8EA0C2"
    functional:
      - "#34D399"
      - "#FBBF24"
      - "#F87171"
      - "#60A5FA"
todos:
  - id: verify-anchors
    content: 使用 [mcp:codegraph] 核对页面、API、路由与类型插入点
    status: completed
  - id: backend-workspace-api
    content: 实现工作区变更与成果物只读接口及测试
    status: completed
    dependencies:
      - verify-anchors
  - id: frontend-api-i18n
    content: 扩展前端 API 类型并补齐中英文案
    status: completed
    dependencies:
      - verify-anchors
  - id: aichat-page
    content: 实现 AIChat 三栏页面与会话发送交互
    status: completed
    dependencies:
      - frontend-api-i18n
      - backend-workspace-api
  - id: wire-navigation-styles
    content: 注册导航入口并添加三栏响应式样式
    status: completed
    dependencies:
      - aichat-page
  - id: final-review
    content: 使用 [subagent:code-explorer] 复核影响范围并运行构建检查
    status: completed
    dependencies:
      - wire-navigation-styles
---

## User Requirements

新增一个独立的 AIChat 页面，用于集中查看和操作 AI 会话。页面采用三栏结构：左侧展示会话历史，中间展示当前会话消息、响应内容和输入区，右侧展示该会话相关的文件变更与成果物。

## Product Overview

每个现有任务视为一条会话。用户可以从历史列表切换会话，查看任务目标、用户追问、系统处理记录和最终响应；也可以在中间区域发起新会话或继续当前会话。右侧面板围绕当前会话展示工作区文件状态、具体变更和成果物文件，点击后可展开查看文本内容或差异内容。

## Core Features

- 左侧会话历史：按更新时间列出会话，支持搜索与状态标识，并可快速新建会话。
- 中间会话区域：按时间线展示目标、用户输入、处理记录、响应和最终结果，支持发送消息与继续当前会话。
- 右侧展示区域：切换“文件变更”和“成果物”两类内容，点击文件展开查看差异或文件内容。
- 状态与边界处理：无会话、非 Git 工作区、无变更、无成果物、文件过大或读取失败时给出清晰提示。
- 保持现有页面导航风格一致，新增入口后可从侧边栏进入 AIChat 页面。

## Tech Stack Selection

- 前端沿用现有栈：React 19、TypeScript、Vite 8、Tailwind CSS 4、Phosphor Icons、项目内 shadcn 风格 UI 基础组件。
- 后端沿用现有栈：Node.js TypeScript HTTP API、Prisma 存储、现有 `ApiServer` 手动路由分发、`json()` 响应工具与鉴权机制。
- 不新增前端路由库，继续使用 `App.tsx` 的 hash 路由。
- 不新增独立会话模型，直接复用 Task 作为会话实体。

## Implementation Approach

采用“前端新页面 + 后端只读工作区接口”的方案：

- 会话历史来自现有 `Overview.tasks`，AIChat 页面复用 `App.tsx` 已有的 5 秒轮询和 SSE 触发刷新结果。
- 会话详情来自现有 `api.flow(taskId)`，其中 `task`、`origin`、`runs[].inputs`、`deliveries`、`journal`、`result.summary` 可组合成消息时间线。
- 新会话调用现有 `POST /api/tasks`，继续会话调用现有 `POST /api/tasks/:id/messages`。
- 右侧新增后端只读接口，按任务读取工作区 Git 状态和成果物元数据，并按文件懒加载 diff 或文件内容，避免一次性返回大量文本。

关键决策：

- 不在任务列表接口中内嵌文件 diff，避免每次轮询都读取工作区。
- 列表接口只返回元数据，详情接口按需返回单个文件内容，降低网络和渲染压力。
- 工作区可能不是 Git 仓库，因此 Git 能力必须降级为“无 Git 变更”，不能影响成果物展示。
- 所有路径必须解析并限制在任务工作区内，防止通过成果物路径读取工作区外文件。

性能与复杂度：

- 会话列表复杂度为现有 overview 数据量 O(T)，不增加额外轮询。
- 工作区状态读取为一次任务查询加一次 `git status`，复杂度 O(F)，F 为工作区文件数。
- 文件详情读取复杂度 O(P)，P 为单文件大小，服务端截断至 262,144 字节，前端仅渲染当前选中文件。

## Implementation Notes

- `App.tsx` 中新增 `"aichat"` 到 `Page` union 与 `pages[]` 后，`initialPage()` 和 `navigate()` 会自动接受该 hash；仍需新增渲染分支。
- 建议 `AiChatPage` 使用 `lazy()` 与 `Suspense` 加载，保持现有 `RouterPage`、`SystemPage` 的性能模式。
- AIChat 页面不应自行开启高频轮询；通过 `data.generatedAt` 变化触发当前会话详情刷新即可。
- 新会话创建成功后，后端 `IngressResult` 只提供 `trigger`，前端应扩展 `createTask` 返回类型，并通过 `originTriggerId === trigger.id` 选中新任务。
- 后端新接口放在鉴权代码之后，继续复用 Bearer token 校验；不要把绝对路径、密钥或大段文件内容写入日志。
- Git 命令使用 `execFileSync("git", args, { cwd, stdio: "pipe", timeout })` 的参数数组形式，禁止拼接 shell 命令。
- 成果物路径可能是绝对路径或相对路径；相对路径基于 `task.workspacePath` 解析，绝对路径也必须通过工作区范围校验。
- 对非 Git 目录、`git` 不可用、文件不存在、文件过大等情况返回结构化状态，避免 500。
- 所有新文案同步添加到 `locales/en.ts` 和 `locales/zh.ts`，不硬编码中文业务文案到组件中。
- 不重构现有 Tasks、Router、Details 页面，仅局部插入 AIChat 相关代码。

## Architecture Design

```mermaid
flowchart LR
  A[App.tsx hash 路由] --> B[AiChatPage.tsx]
  B --> C[api.ts 前端 API 客户端]
  C --> D[ConsoleView 任务流接口]
  C --> E[ApiServer 工作区接口]
  E --> F[WorkspaceView 辅助模块]
  F --> G[任务工作区 Git 状态]
  F --> H[成果物文件读取]
  B --> I[styles.css 三栏布局]
```

组件职责：

- `App.tsx`：注册页面入口、传入 overview 数据与刷新通知能力。
- `AiChatPage.tsx`：三栏布局、会话选择、消息时间线、右侧文件面板。
- `api.ts`：封装任务流、工作区列表、工作区文件详情、任务创建和继续发送消息。
- `ApiServer` 与 `WorkspaceView`：提供只读工作区数据，负责鉴权、路径安全和内容截断。

## Directory Structure

```text
d:/my_git/opensuperagent/
├── frontend/
│   └── src/
│       ├── App.tsx
│       │   # [MODIFY] 新增 aichat 页面类型、导航项、lazy 加载与渲染分支；复用现有 refresh 和 notify。
│       ├── api.ts
│       │   # [MODIFY] 新增 IngressResult 最小类型、tasks() 方法、WorkspaceSnapshot 与 WorkspaceFileView 类型；扩展 createTask 返回类型；新增 workspaceSnapshot 与 workspaceFile 请求方法。
│       ├── pages/
│       │   └── AiChatPage.tsx
│       │       # [NEW] AIChat 三栏页面。左侧会话历史；中间消息时间线与输入框；右侧文件变更和成果物面板；处理加载、空态、错误态和发送状态。
│       ├── locales/
│       │   ├── en.ts
│       │   │   # [MODIFY] 新增 nav.aichat 与 aichat.* 英文文案。
│       │   │   # 覆盖标题、描述、新建会话、搜索、消息、响应、文件变更、成果物、空态、错误提示等。
│       │   └── zh.ts
│       │       # [MODIFY] 新增 nav.aichat 与 aichat.* 中文文案，键名与 en.ts 完全一致。
│       └── styles.css
│           # [MODIFY] 新增 .aichat-* 三栏布局、会话列表、消息气泡、时间线状态、右侧文件列表、diff 预览和响应式断点样式。
├── backend/
│   ├── src/
│   │   └── api/
│   │       ├── server.ts
│   │       │   # [MODIFY] 在任务路由附近新增两个 GET 路由：工作区快照与工作区文件详情；复用 json、鉴权、任务查询和现有错误映射。
│   │       │   # GET /api/tasks/:id/workspace 返回 Git 状态、变更文件列表、成果物列表与元数据。
│   │       │   # GET /api/tasks/:id/workspace/file?path={path} 返回单个 diff 或文件内容。
│   │       └── workspace-view.ts
│   │           # [NEW] 工作区读取辅助模块。封装任务工作区解析、Git 状态读取、成果物元数据收集、安全路径校验、文件内容读取与截断。
│   └── test/
│       └── workspace-view.test.ts
│           # [NEW] 覆盖非 Git 工作区、Git 工作区变更列表、成果物相对和绝对路径、越界路径拒绝、内容截断与文件不存在。
```

## Key Code Structures

```typescript
interface WorkspaceChangeView {
  path: string;
  status: string;
  isUntracked: boolean;
}

interface WorkspaceArtifactView {
  path: string;
  displayPath: string;
  exists: boolean;
  size: number | null;
}

interface WorkspaceSnapshot {
  taskId: string;
  mode: "git" | "plain" | "unavailable";
  changes: WorkspaceChangeView[];
  artifacts: WorkspaceArtifactView[];
  message: string | null;
}

interface WorkspaceFileView {
  taskId: string;
  path: string;
  kind: "change" | "artifact";
  status: string | null;
  content: string;
  truncated: boolean;
  message: string | null;
}
```

## Design Overview

沿用现有控制台的深色专业视觉和 shadcn 风格基础组件，但为 AIChat 设计更聚焦的三栏工作区：左侧历史轻量收敛，中间会话成为视觉核心，右侧结果面板提供清晰的文件与成果物上下文。

## Page Blocks

- 顶部标题区：显示 AIChat 标题、简短说明、新建会话按钮；与现有 `PageHeading` 风格保持一致。
- 左侧历史栏：会话卡片列表，包含标题摘要、状态点、更新时间和搜索框；选中态使用高亮边框和柔和光晕。
- 中间会话区：上半部分展示目标、用户消息、响应和处理记录时间线；底部固定输入区，带发送按钮和快捷键提示。
- 右侧结果区：使用“文件变更 / 成果物”分段切换；文件行显示状态色标、路径和大小，点击展开只读内容区。
- 状态提示区：空会话、非 Git 工作区、读取失败和文件过大均使用低干扰提示卡片，不打断主流程。

## Interaction

会话卡片、文件行和分段切换均有悬停反馈；消息发送后进入短暂 loading 状态；文件展开使用平滑高度过渡；长 diff 使用等宽字体和横向滚动。响应式下，窄屏先将右栏折叠到中部下方，更窄时左栏变为横向会话条。

## Agent Extensions

### MCP

- **codegraph**
- Purpose: 在实施前核对 `App.tsx` 页面注册、`api.ts` 调用点、`server.ts` 路由插入点和相关类型定义。
- Expected outcome: 获得精确符号位置与调用路径，避免漏改或重复实现。

### SubAgent

- **code-explorer**
- Purpose: 在完成后复核三栏页面、后端接口、i18n 键名和测试文件的影响范围与模式一致性。
- Expected outcome: 输出所有受影响文件和潜在遗漏点，便于最终构建验证前修正。