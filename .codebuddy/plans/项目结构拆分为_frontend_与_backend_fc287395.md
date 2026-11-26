---
name: 项目结构拆分为 frontend 与 backend
overview: 将现有前端 web 迁移为 frontend，后端代码集中到 backend，根目录作为工作区/发布入口负责安装与并行启动两个子项目，并同步更新构建、静态资源路径和双语 README。
todos:
  - id: audit-current-references
    content: 使用 [subagent:code-explorer] 审计 web、src、seed 与脚本引用
    status: completed
  - id: split-backend-frontend
    content: 迁移前端为 frontend，后端代码与资源进入 backend
    status: completed
    dependencies:
      - audit-current-references
  - id: configure-subprojects
    content: 创建 backend 包脚本与配置，调整 frontend 构建输出
    status: completed
    dependencies:
      - split-backend-frontend
  - id: root-dev-orchestration
    content: 更新根包脚本、dev 启动器和工作区配置
    status: completed
    dependencies:
      - configure-subprojects
  - id: paths-and-packaging
    content: 修正静态资源路径、发布文件清单与包校验脚本
    status: completed
    dependencies:
      - configure-subprojects
  - id: update-docs-locks
    content: 更新中英文 README 与锁文件
    status: completed
    dependencies:
      - root-dev-orchestration
      - paths-and-packaging
  - id: verify-restructure
    content: 运行类型检查、测试、构建和包安装校验
    status: completed
    dependencies:
      - update-docs-locks
---

## User Requirements

- 调整项目目录结构，使根目录统一管理和初始化两个子项目。
- 将现有前端项目目录 `web` 改名为 `frontend`。
- 新建后端子项目 `backend`，把后端相关代码与资源迁入其中。
- 更新中文、英文 README，说明新目录结构与本地开发方式。
- 根项目保留发布能力，并让命令行入口、构建产物和发布校验适配新结构。
- 根项目执行 `npm run dev` 时，先为 `backend`、`frontend` 安装依赖，再并行启动两个子项目。

## Product Overview

项目从单包结构调整为“根项目编排 + backend + frontend”的结构。根项目负责统一脚本入口、依赖初始化、并行开发启动和发布包装；后端负责 CLI、API、任务执行与静态页面托管；前端继续提供控制台页面，并通过开发代理访问后端 API。

## Core Features

- 前端目录从 `web` 迁移为 `frontend`，开发时继续通过 Vite 代理访问后端。
- 后端代码、测试、种子数据、示例配置和后端校验脚本集中到 `backend`。
- 根 `npm run dev` 先安装两个子项目依赖，再并行常驻启动后端和前端。
- 根构建顺序为：清理产物、构建后端、构建前端，并将前端产物输出到 `backend/dist/frontend`。
- 中英文 README 同步更新目录说明、启动命令、构建和检查命令。

## Tech Stack Selection

- 后端继续沿用现有 TypeScript、Node.js、Node HTTP API、CLI 与测试脚本，避免重写业务逻辑。
- 前端继续沿用现有 React、Vite、TypeScript、Tailwind CSS 技术栈，仅调整目录名与构建输出目录。
- 根项目继续使用 npm scripts 作为统一入口，并新增一个轻量 Node.js 启动器负责依赖安装与并行进程管理。
- 不新增并发运行依赖，使用 Node.js 内置 `child_process` 实现跨平台启动、信号转发和退出码传播。
- 保留根 npm 包发布能力；根包保留 CLI 运行时依赖，后端包保留独立开发所需依赖。

## Implementation Approach

整体采用“物理迁移 + 脚本委托 + 产物重定位”的方式：先把前端和后端代码迁移到明确目录，再让根脚本只负责编排，具体构建、测试、类型检查由子项目脚本执行。

关键决策：

- 根项目不依赖 npm workspaces 完成开发启动，因为用户明确要求 `npm run dev` 主动安装两个子项目；使用独立启动器能精确控制安装顺序和启动时机。
- `pnpm-workspace.yaml` 应补充 `packages` 列表，保留现有 `allowBuilds`，兼容 pnpm 用户。
- 根包仍保留发布字段，但 `main`、`bin`、`files` 全部指向 `backend` 产物，确保全局安装后 CLI 行为不变。
- 前端构建输出改为 `backend/dist/frontend`，让后端运行时继续从单一静态目录提供控制台页面。
- 后端包可独立开发与测试；根包保留必要的运行时依赖，避免发布后找不到后端产物依赖。

性能与可靠性：

- 依赖安装阶段是串行的，避免两个 npm 进程争用缓存和锁文件；开发服务启动阶段是并行的，缩短等待时间。
- 构建复杂度与现有源码规模线性相关，不引入额外扫描或打包阶段。
- 启动器需要监听 `SIGINT`、`SIGTERM`，在任一子进程异常退出时关闭另一个子进程，避免残留端口占用。
- Windows 下启动 `npm` 时使用 `shell: true` 或解析 `npm.cmd`，避免 `.cmd` 执行失败。

## Implementation Notes

- 保留 `opensuperagent init`、`opensuperagent serve` 行为；迁移后 `backend/src/cli.ts` 中的 `ROOT = resolve(__dirname, "..")` 会自然指向 `backend/`，因此 `config.example.yaml` 与 `seed` 应放在 `backend/` 根目录。
- `backend/src/api/server.ts` 的静态资源查找需要覆盖编译态和源码态：编译态从 `backend/dist/api` 找到 `backend/dist/frontend`，源码态从 `backend/src/api` 找到 `backend/dist/frontend`，并保留当前工作目录兜底。
- 找不到前端产物时的提示文案应从 `npm run build:web` 更新为根项目的 `npm run build:frontend` 或 `npm run build`。
- `scripts/verify-npm-package.mjs` 中已安装包内的 `dist/app.js`、`dist/config.js`、`dist/session/pizza-agent.js` 断言需要改为 `backend/dist/...`，并新增 `backend/dist/frontend/index.html` 存在性检查。
- `scripts/prepare-package.mjs` 继续调用根 `npm run build`，无需改变发布流程语义。
- 原有 `scripts/verify-native-live.ts`、`scripts/verify-catalog-live.ts` 依赖 `../src`，应与 `src` 一起迁入 `backend/scripts`，保持相对路径有效。
- 包校验脚本只输出必要状态，避免打印配置内容、API Key 或完整安装日志。
- 不做无关重构；API 路由、CLI 命令、Worker、Skill、Seed 导入逻辑保持不变。

## Architecture Design

```mermaid
flowchart LR
  Root[Root scripts] -->|dev install then spawn| Backend[backend dev]
  Root -->|dev install then spawn| Frontend[frontend dev]
  Frontend -->|Vite proxy API and hooks| Backend
  Root -->|build backend then frontend| Dist[backend/dist]
  Dist --> FrontendAssets[backend/dist/frontend]
  Backend -->|serve static assets| FrontendAssets
```

根目录作为编排层和发布层；`backend` 是实际服务与 CLI 实现；`frontend` 是 Vite 开发服务器与构建输入；发布产物集中在 `backend/dist`，前端静态资源位于 `backend/dist/frontend`。

## Directory Structure Summary

本次调整会迁移现有源码与测试，新增子项目配置与启动器，并更新根包脚本、发布校验和双语文档。

```text
d:/my_git/opensuperagent/
├── package.json                         # [MODIFY] 根包编排入口。dev 指向 scripts/dev.mjs；build、typecheck、test、start、verify 等委托或指向 backend；files 包含 backend/dist、backend/seed、backend/config.example.yaml、README.en.md、resource；main/bin 指向 backend/dist。
├── package-lock.json                    # [MODIFY] 根据根包依赖变化重新生成，保留发布所需运行时依赖。
├── pnpm-lock.yaml                       # [MODIFY] 根据新 workspace 布局和子包变化更新锁文件。
├── pnpm-workspace.yaml                  # [MODIFY] 保留 allowBuilds，并添加 backend、frontend 到 packages。
├── tsconfig.json                        # [MOVE] 迁到 backend/tsconfig.json，根目录不再保存 TypeScript 源码配置。
├── src/**                               # [MOVE] 迁到 backend/src/**，包含 CLI、API、App、配置、存储、执行等全部后端源码。
├── test/**                              # [MOVE] 迁到 backend/test/**，保持与 backend/src 的相对导入关系。
├── seed/**                              # [MOVE] 迁到 backend/seed/**，供 backend CLI init 与 catalog 导入使用。
├── config.example.yaml                  # [MOVE] 迁到 backend/config.example.yaml，供 backend init 复制默认配置。
├── web/**                               # [MOVE] 整体迁移为 frontend/**，包含前端源码、页面、组件和静态资源。
├── scripts/
│   ├── prepare-package.mjs              # [MODIFY] 确保 prepack 仍调用根 build，并兼容新的 backend 产物布局。
│   ├── verify-npm-package.mjs           # [MODIFY] 更新安装包内 dist 路径断言，检查 backend/dist 与 frontend 静态产物，启动 CLI 校验 API 与页面。
│   └── dev.mjs                          # [NEW] 根开发启动器：顺序安装 backend、frontend 依赖，再并行启动两个子项目，处理信号与退出码。
├── backend/
│   ├── package.json                     # [NEW] 后端子项目配置。包含 CLI、serve、build、typecheck、test、verify 脚本，以及原有运行时与开发依赖。
│   ├── tsconfig.json                    # [NEW] 从根 tsconfig 迁移。rootDir 为 src，outDir 为 dist，仅编译 backend/src。
│   ├── src/**                           # [MOVE] 后端源码目标目录，保持现有模块结构和相对导入。
│   ├── src/api/server.ts                # [MODIFY] 更新 resolveWebRoot 候选路径，使其读取 backend/dist/frontend，并更新静态资源缺失提示。
│   ├── test/**                          # [MOVE] 后端测试目标目录，测试命令从 backend 目录执行。
│   ├── seed/**                          # [MOVE] 后端种子数据目标目录，供 CLI init 导入。
│   ├── config.example.yaml              # [MOVE] 后端默认配置模板。
│   ├── scripts/verify-native-live.ts    # [MOVE] 后端 live 校验脚本，保持与 ../src 的相对路径。
│   ├── scripts/verify-catalog-live.ts   # [MOVE] 后端 catalog live 校验脚本，保持与 ../src 的相对路径。
│   └── dist/                            # [GENERATED] 后端编译产物与前端静态产物目录，发布包中包含该目录。
├── frontend/
│   ├── package.json                     # [MODIFY] 从 web/package.json 迁移并改名，name 改为 frontend，保留 dev/build/lint/preview 脚本。
│   ├── vite.config.ts                   # [MODIFY] 保持 5173 端口与代理配置，将 build.outDir 改为 ../backend/dist/frontend，并确保类型为 module。
│   ├── tsconfig*.json                   # [MOVE] 前端 TypeScript 配置随项目迁移，无需改变编译语义。
│   └── src/**                           # [MOVE] 前端源码目标目录，UI 行为和页面逻辑保持不变。
├── README.md                            # [MODIFY] 中文文档：更新目录结构、本地开发命令、构建检查命令和前后端启动说明。
├── README.en.md                         # [MODIFY] 英文文档：同步更新结构说明、开发命令和构建检查命令。
└── resource/                            # [UNCHANGED] 发布包仍包含 resource/flow.png，包校验保持不变。
```

根包脚本建议：

- `dev`：运行 `node scripts/dev.mjs`。
- `dev:backend`：运行 `npm --prefix backend run dev`。
- `dev:frontend`：运行 `npm --prefix frontend run dev`。
- `build`：先执行根 `clean`，再依次执行 `npm --prefix backend run build` 与 `npm --prefix frontend run build`。
- `start`：运行 `node backend/dist/cli.js`。
- `typecheck`、`test`、`verify:live`、`verify:catalog`：委托给 backend 子项目。
- `prepublishOnly`：继续使用根 `typecheck`、`frontend lint`、`backend test` 顺序校验。

启动器行为：

- 在 `backend`、`frontend` 中优先使用 `npm ci`，锁文件缺失时回退 `npm install`。
- 安装成功后并行启动 `npm --prefix backend run dev -- serve` 与 `npm --prefix frontend run dev`。
- 子进程输出直接继承到终端，便于开发调试。
- 收到中断信号时先停止子进程，再退出自身；任一开发服务异常退出时停止另一个服务。

## SubAgent

- **code-explorer**
- Purpose: 审计迁移前后所有 `web`、`src`、`seed`、`dist`、脚本路径和相对导入引用，发现遗漏的硬编码路径。
- Expected outcome: 输出完整的残留引用清单和需要调整的文件列表，并在最终验证阶段确认无旧路径残留。