---
name: opensuperagent-e2e-selftest-plan
overview: 制定一轮不新增测试代码的自测计划：用 `npm run dev` 启动应用，通过 Playwright CLI 访问默认前端 5173，复用现有 e2e mock 验证“需求/目标提交 → Router/Worker/Handoff/Delivery → 结果验收”的应用内全流程，并验证 `npm run build` / `npm start` 的部署产物可运行。
todos:
  - id: preflight
    content: 检查 Node 版本、端口占用、依赖与测试基线
    status: completed
  - id: dev-smoke
    content: 启动 dev，用 [skill:playwright-cli] 访问 5173 冒烟
    status: completed
    dependencies:
      - preflight
  - id: mock-flow
    content: 运行现有 mock 用例覆盖需求到交付
    status: completed
    dependencies:
      - preflight
  - id: cli-review
    content: 用 [skill:playwright-cli] 复核关键界面并截图
    status: completed
    dependencies:
      - dev-smoke
      - mock-flow
  - id: deploy-build
    content: 构建产物并用 serve 启动部署服务
    status: completed
    dependencies:
      - mock-flow
  - id: deploy-smoke
    content: 用 [skill:playwright-cli] 验证部署静态页
    status: completed
    dependencies:
      - deploy-build
  - id: report
    content: 汇总 PASS/FAIL、截图、阻塞项与结论
    status: completed
    dependencies:
      - cli-review
      - deploy-smoke
---

## 产品概述

对 OpenSuperAgent 做一轮不新增测试代码、不修改仓库代码的自测。通过工程目录启动应用，并用 Playwright 访问默认前端控制台，验证应用内“需求或目标发起 → 任务流转 → 结果验收 → 构建部署产物可运行”的全过程是否可运行。

## 核心内容

- 在工程目录 `d:/my_git/opensuperagent` 执行 `npm run dev`，等待后端健康检查和前端开发服务器就绪。
- 使用 Playwright CLI 访问 `http://localhost:5173`，后端 API 经 Vite 代理到 `127.0.0.1:7420`，不将端口改为 3000。
- 复用现有 `e2e/fixtures.ts` 的内存 mock API 验证任务全流程，不配置真实模型 API Key。
- 覆盖 New goal 或 AI Chat 需求提交、任务列表、任务详情、事件日志、任务关系图、Router/Worker/Handoff/Delivery 消息、结果展示与刷新后保持。
- 验证 `npm run build` 生成部署产物，并用 `npm start -- serve` 或 `node backend/dist/cli.js serve` 启动构建后的服务。
- 输出每步 PASS/FAIL、截图、控制台错误、网络失败、阻塞项与总体结论。

## 边界

- 本轮不验证真实模型调用、真实 Worker 执行、真实 AgentOS VM 执行。
- Windows 环境下 AgentOS sidecar 受限，真实执行链路不作为本轮必测项。
- 不新增测试脚本，不修改配置文件，不调整端口到 3000。

## 技术基线与测试策略

- 项目栈：React 与 Vite 前端，Node.js 后端 API 与 CLI，Playwright Test 与现有 e2e mock fixtures。
- 环境要求：Node.js >= 22.19.0，PowerShell，工作区 `d:/my_git/opensuperagent`。
- 默认地址：
- 前端开发服务器：`http://localhost:5173`
- 后端服务与健康检查：`http://127.0.0.1:7420/health`
- 部署服务静态页：构建后由后端在 `http://127.0.0.1:7420` 提供。
- Mock 取舍：
- Playwright CLI 适合真实浏览器访问、点击、截图与页面内容提取，但不直接复用 `page.route` fixture。
- 为坚持不新增代码，本轮以现有 `npm run test:e2e` 作为 mock 全流程主验证，因其直接加载 `e2e/fixtures.ts`。
- 再用 `[skill:playwright-cli]` 对 dev 页面和部署产物做浏览器冒烟、截图、控制台与网络检查。

## 前置检查

- 执行 `node -v`，确认 Node.js >= 22.19.0。
- 检查 5173 与 7420 端口是否被占用；若占用，记录为阻塞或关闭无关进程后再启动。
- 检查根目录下无 `.env` 文件，确认本轮不依赖真实模型 API Key。
- 记录 Git 状态，确保测试过程中不产生源码或配置改动。
- 注意 `scripts/dev.mjs` 可能按 `package.json` 校验结果自动安装 backend 与 frontend 依赖；若发生，仅记录，不做源码变更。

## 启动与访问步骤

- 在工程根目录执行 `npm run dev`。
- 等待日志出现后端健康检查通过，并确认 `http://127.0.0.1:7420/health` 返回 `ok: true`。
- 等待 Vite 前端启动，确认 `http://localhost:5173` 可访问。
- 用 `[skill:playwright-cli]` 打开 `http://localhost:5173`，截图并记录页面标题、控制台错误和失败请求。
- 若真实 dev 页面因缺少模型配置导致后端启动失败，记录为环境阻塞，并继续用现有 e2e mock 完成流程验证。

## 全流程测试矩阵

- 概览页：
- 打开根路径，确认标题 `Make collaboration traceable.` 可见。
- 检查 `.stats-strip` 有统计卡，`.component-card` 有运行组件卡，`.flow-panel .react-flow` 可见。
- 检查 `/api/overview` 与 `/api/events` 请求存在且无异常。
- 需求发起：
- 点击 `New goal`，在 `Task goal` 输入目标，点击 `Submit goal`。
- 检查 `POST /api/tasks` 载荷包含 `{text}`。
- 检查 toast `Request queued` 出现。
- 可选补充 `Working directory (optional)`，检查载荷带 `workingDir`。
- 任务列表与详情：
- 进入 `#tasks`，确认标题 `Every goal, moving forward.`。
- 搜索 `Refactor`，过滤出目标任务；搜索 `no match` 时显示空状态。
- 打开任务详情，确认任务目标、状态、Graph 与 Event log 可切换。
- 在 Event log 中确认 `read_file`、`src/auth/login.ts`、结果内容和 `Succeeded`。
- 任务流转链路：
- 在概览页依次打开 Router、Handoff、Delivery 组件消息弹窗。
- 检查 Router 消息包含 `Route this request` 与 `Forwarded to Worker backend`。
- 检查 Handoff 消息包含 `Handoff to coder`。
- 检查 Delivery 消息包含 `Sent` 或交付内容。
- 进入 `#connections`，确认消息来源切换正常且不误显示 Handoff 内容。
- 任务关系与目标追踪：
- 进入 `#taskGraph`，确认标题 `Task relation graph`。
- 检查关系图节点存在，聚焦中间节点后上下游节点变化正常。
- 点击节点按钮可打开任务详情。
- AI Chat 会话：
- 进入 `#aichat`，确认标题 `AI conversations`。
- 新建会话并发送目标，检查 `POST /api/tasks`。
- 切换会话，检查 `GET /api/tasks/:id/flow`。
- 在会话内发送消息，检查 `POST /api/tasks/:id/messages` 与 `Message sent`。
- 结果验收与持久化：
- 查看任务 flow、journal、delivery 结果，确认成功状态与交付内容可见。
- 刷新页面后重新进入任务详情与关系图，确认状态和结果未丢失。
- 记录任何 404、500、未捕获异常或空白页。
- 辅助链路：
- 如时间允许，进入 `#memory` 验证记忆列表、搜索、创建、编辑、删除。
- 进入 `#schedules` 验证定时任务列表、创建弹窗、规则预览、启停和 Run now。

## 部署验证

- 停止 dev 进程，确认 5173 与 7420 已释放。
- 执行 `npm run build`，确认 backend 与 frontend 构建成功。
- 检查 `backend/dist/frontend/index.html` 存在。
- 运行 `npm start -- serve` 或 `node backend/dist/cli.js serve`；注意直接运行 `npm start` 只会打印帮助，不作为部署成功依据。
- 访问 `http://127.0.0.1:7420`，用 `[skill:playwright-cli]` 截图并检查核心页面、静态资源、控制台错误和接口请求。
- 停止部署服务，记录部署验证结论。

## 复用文件与只读参考

- `d:/my_git/opensuperagent/package.json`：确认 dev、build、start、test:e2e 脚本。
- `d:/my_git/opensuperagent/scripts/dev.mjs`：确认 dev 启动顺序、健康检查与环境变量加载方式。
- `d:/my_git/opensuperagent/frontend/vite.config.ts`：确认 5173 端口、代理与构建输出目录。
- `d:/my_git/opensuperagent/playwright.config.ts`：确认 Playwright baseURL 与 webServer 配置。
- `d:/my_git/opensuperagent/e2e/fixtures.ts`：复用 mock API 范围与页面语言设置。
- `d:/my_git/opensuperagent/e2e/app.spec.ts`：参考核心流程断言和关键 UI 文案。
- `d:/my_git/opensuperagent/e2e/TEST_POINTS.md`：参考定时任务、AI Chat、记忆测试点。
- `d:/my_git/opensuperagent/backend/src/cli.ts`：确认部署启动必须带 `serve` 参数。
- `d:/my_git/opensuperagent/README.md`：确认本地开发与构建校验命令。
- `d:/my_git/opensuperagent/软件开发流程时序图.md`：作为“需求到上线”业务语义参考，本轮不逐项验证组织流程。

## 执行注意

- 保持测试过程只读，不修改源码、配置、测试文件或端口设置。
- 每个阶段保存截图与关键日志，避免在报告中粘贴大段无上下文日志。
- 对失败项区分代码缺陷、环境阻塞和 mock 边界，避免把真实模型或 AgentOS 限制误判为应用流程失败。
- 停止 dev 与部署服务后再结束测试，避免遗留后台进程。

## Agent Extensions

### Skill

- **playwright-cli**
- Purpose: 用 Playwright CLI 打开 dev 页面与部署静态页，执行点击、输入、截图、页面内容提取和浏览器检查。
- Expected outcome: 每个阶段获得可核验的截图、页面元素检查结果、控制台错误与网络失败记录。