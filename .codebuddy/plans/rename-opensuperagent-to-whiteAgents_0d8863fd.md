---
name: rename-opensuperagent-to-whiteAgents
overview: 将项目内所有 opensuperagent 命名统一改为 whiteAgents（展示名 whiteAgents、小写标识符 whiteagents、环境变量 WHITEAGENTS_*），彻底替换不做旧名兼容，保持本地目录与 Git remote 不变。
todos:
  - id: root-package-and-docs
    content: 替换根包信息、lockfile、中英文文档、架构图与 .env.local 键名
    status: completed
  - id: backend-config-and-cli
    content: 替换后端配置、路径常量、CLI 输出及 dev/verify 脚本中的旧名与环境变量
    status: completed
    dependencies:
      - root-package-and-docs
  - id: backend-runtime
    content: 替换后端运行时品牌、提示词、MCP、渠道标记、LLM 与沙箱环境变量
    status: completed
    dependencies:
      - backend-config-and-cli
  - id: frontend-e2e-tests
    content: 替换前端标题、i18n 键、e2e 夹具与后端测试中的名称及断言
    status: completed
    dependencies:
      - root-package-and-docs
      - backend-runtime
  - id: generated-and-logs
    content: 同步历史测试日志文本与 Prisma 生成文件元数据
    status: completed
    dependencies:
      - backend-runtime
  - id: verify-residual-and-tests
    content: 使用 [subagent:code-explorer] 审计残留引用并执行 typecheck、test 与 lint 验证
    status: completed
    dependencies:
      - frontend-e2e-tests
      - generated-and-logs
---

## 用户需求

将项目名从 `opensuperagent` 全面改为 `whiteAgents`，彻底替换不做旧名兼容。

## 已确认的命名口径

- 展示名、品牌文案、标题、文档：`whiteAgents`
- 小写标识符（npm 包名、CLI 命令、数据目录、`localStorage` 键、MCP client name、User-Agent、GitHub 回显标记、默认 mention 等）：`whiteagents`（如 `~/.whiteagents`、`@whiteagents`、`whiteagents.language`、`whiteagents-backend`）
- 环境变量前缀：`WHITEAGENTS_*`（如 `WHITEAGENTS_CONFIG`、`WHITEAGENTS_DATA_ROOT`、`WHITEAGENTS_DB_PROVIDER`、`WHITEAGENTS_ADMIN_TOKEN`、`WHITEAGENTS_TEAMS_DIR`、`WHITEAGENTS_LLM_*`、`WHITEAGENTS_SKIP_REMOTE_SKILL_INSTALL`、`WHITEAGENTS_AGENTOS_TEST_MODE`）
- 保持本地目录 `d:/my_git/opensuperagent` 和 Git remote `https://github.com/zb0413/opensuperagent.git` 不变；`package.json` 中仓库 URL 保留原 owner，仅将项目名段替换为 `whiteAgents`

## 覆盖范围

- 包管理、CLI、配置文件、环境变量、后端运行时标识与提示词、渠道协议标记、前端标题与本地化键、e2e 与单元测试、中英文文档、历史测试日志、Prisma 生成文件元数据与本地 `.env.local` 的环境变量名。
- 要求结果中不残留 `opensuperagent` / `OpenSuperAgent` / `OPENSUPERAGENT_*` 引用（因目录不改名而仍指向实际磁盘绝对路径的 Prisma 生成元数据除外）。

## Tech Stack

- 现有 Node.js 22 + TypeScript 后端（ESM、Zod、Prisma、tsx、node:test）
- React 19 + Vite + Tailwind CSS 4 前端
- npm 根包与 lockfile、pnpm workspace/lockfile、Playwright e2e
- 不改技术栈，仅做命名迁移

## Implementation Approach

采用「按形态分层、大小写敏感」的确定性替换策略，而非盲目全局小写替换：

1. 展示形态：`OpenSuperAgent` 与文档/标题中的项目名 → `whiteAgents`；`user.name=OpenSuperAgent`、飞书 bot 名 `OpenSuperAgent-{user}`、`User-Agent: OpenSuperAgent` 等品牌性字符串按展示名统一为 `whiteAgents`。
2. 标识符形态：`opensuperagent` → `whiteagents`（包名、bin、CLI 输出、数据目录 `.whiteagents`、忽略目录、`@whiteagents` mention、GitHub 回显标记、MCP client name、pizza workspaceId、feishu source、localStorage key、数据库名、tarball 名、`node_modules/whiteagents` 路径）。
3. 环境变量形态：`OPENSUPERAGENT_` → `WHITEAGENTS_`（全部后端源码、配置注释、脚本、测试与本地 `.env.local`）。
4. 不放宽旧名兼容逻辑，不做别名或回退，符合「彻底替换」要求；不修改 `.git` 配置、node_modules 与第三方依赖标识符。

关键权衡：

- npm 包名规则不允许大写，故根包 `name` 与 bin 使用小写 `whiteagents`；品牌展示保留用户指定的 `whiteAgents`。
- `backend/src/generated/prisma-*/{index,edge,wasm}.js` 中的 `D:\my_git\opensuperagent\backend\...` 是 Prisma 生成时写入的磁盘绝对路径元数据。由于本地目录明确不改名，重新执行 `prisma generate` 仍会写出同一路径；因此对这些生成文件仅同步替换非路径的旧名（如有），保留与实际磁盘一致的路径元数据，避免把元数据改成不存在的路径。历史测试日志则直接文本替换旧名。
- `package-lock.json` 需同步根 `name`、packages[""].name 和 `bin` 字段，保持与 `package.json` 一致，避免 npm ci 校验失败。
- `backend/config.yaml` 与 `backend/config.example.yaml` 中示例数据库名、webhook 路径、数据目录和环境变量注释同步更新，确保示例与代码一致。

## Implementation Notes

- 跨组件联动必须同步：GitHub 回显标记正则与模板（`backend/src/channels/adapters/github.ts`、`核心组件架构图.md`）、mention 默认值与前端 placeholder/测试（`backend/src/settings/store.ts`、`frontend/src/components/AdapterSettings.tsx`、`backend/test/settings.test.ts`）、localStorage 键（`frontend/src/i18n.ts`、`e2e/fixtures.ts`、`e2e/TEST_POINTS.md`），只改一侧会导致功能不一致。
- 环境变量有 15 个以上引用点，集中在 `backend/src/config.ts`、`backend/src/llm/client.ts`、`backend/src/session/llm-sse-guard.ts`、`backend/src/team/remote-skills.ts`、`backend/src/execution/agentos/vm.ts`、`scripts/dev.mjs`、`scripts/verify-npm-package.mjs` 及 `backend/test/*`；替换后需用全局检索确认零残留。
- `.env.local` 为被 git 忽略的本地密钥文件，仅替换 `OPENSUPERAGENT_AGENTOS_TEST_MODE=1` 的键名，不改动任何密钥值。
- 验证顺序：全局 ripgrep 检索 → `npm run typecheck` → `npm test` → `npm --prefix frontend run lint` 与 `npm run build:frontend` → `npm run verify:package`（如环境允许）。

## Directory Structure

共 57 个受版本控制文件加 1 个本地忽略文件含旧名，按区域分组：

```text
d:/my_git/opensuperagent/
├── package.json                      # [MODIFY] 根包名/bin/repository/homepage/bugs URL 改为 whiteagents 与 whiteAgents
├── package-lock.json                 # [MODIFY] 顶部 name、packages[""].name、bin 与 package.json 对齐
├── README.md                         # [MODIFY] 标题、安装与 CLI 命令、环境变量、数据目录、数据库示例、版权署名、Issue 链接
├── README.en.md                      # [MODIFY] 英文版标题、命令、环境变量、数据目录、数据库示例、版权署名与链接
├── 核心组件架构图.md                   # [MODIFY] 文档标题与 GitHub 回显标记说明
├── .env.local                        # [MODIFY] 仅将 OPENSUPERAGENT_AGENTOS_TEST_MODE 键名改为 WHITEAGENTS_AGENTOS_TEST_MODE
├── scripts/
│   ├── dev.mjs                       # [MODIFY] 配置发现的环境变量与默认配置目录
│   └── verify-npm-package.mjs        # [MODIFY] tarball 名、测试环境变量、node_modules 安装目录与 bin 名
├── backend/
│   ├── package.json                  # [MODIFY] name 改为 whiteagents-backend，description 品牌名
│   ├── config.yaml                   # [MODIFY] data_root、环境变量注释、数据库 URL、webhook 路径示例
│   ├── config.example.yaml           # [MODIFY] 同 config.yaml 的全部示例与注释
│   ├── full-test-output.txt          # [MODIFY] 历史测试输出中的旧名文本替换
│   ├── feishu-test-tap.txt           # [MODIFY] 历史飞书测试输出中的旧名文本替换
│   ├── src/
│   │   ├── config.ts                 # [MODIFY] DEFAULT_DATA_ROOT、defaultConfigDir、全部 OPENSUPERAGENT_* 环境变量及注释
│   │   ├── cli.ts                    # [MODIFY] --version 与 help 输出的 CLI 名称
│   │   ├── app.ts                    # [MODIFY] 启动摘要中的品牌名
│   │   ├── paths.ts                  # [MODIFY] 模块注释中的品牌名
│   │   ├── api/workspace-view.ts     # [MODIFY] 忽略目录 .opensuperagent 改为 .whiteagents
│   │   ├── tasks/artifacts.ts        # [MODIFY] 忽略目录 .opensuperagent 改为 .whiteagents
│   │   ├── tasks/timing-analysis.ts  # [MODIFY] 性能分析提示词品牌名
│   │   ├── tasks/cost-analysis.ts    # [MODIFY] 成本分析提示词品牌名
│   │   ├── router/prompts.ts         # [MODIFY] Router 系统提示词品牌名
│   │   ├── watchdog/index.ts         # [MODIFY] Watchdog 系统提示词品牌名
│   │   ├── settings/store.ts         # [MODIFY] mention 默认值改为 @whiteagents
│   │   ├── session/pizza-agent.ts    # [MODIFY] workspaceId 改为 whiteagents
│   │   ├── session/llm-sse-guard.ts  # [MODIFY] WHITEAGENTS_LLM_SSE_GUARD 开关
│   │   ├── team/remote-skills.ts     # [MODIFY] WHITEAGENTS_SKIP_REMOTE_SKILL_INSTALL 常量
│   │   ├── llm/client.ts             # [MODIFY] WHITEAGENTS_LLM_* 四个环境变量
│   │   ├── execution/agentos/vm.ts   # [MODIFY] WHITEAGENTS_AGENTOS_TEST_MODE
│   │   ├── execution/git.ts          # [MODIFY] git user.name 与 user.email 域名
│   │   ├── mcp/client-manager.ts     # [MODIFY] MCP clientInfo name 改为 whiteagents
│   │   ├── mcp/stateless-http-client.ts # [MODIFY] MCP clientInfo name 改为 whiteagents
│   │   ├── channels/adapters/github.ts # [MODIFY] 回显标记正则与模板、User-Agent
│   │   ├── channels/feishu-setup.ts  # [MODIFY] source、飞书 bot 名称与描述
│   │   └── generated/prisma-sqlite/{index,edge,wasm}.js        # [MODIFY] 检查/同步生成元数据中的旧名，保留实际磁盘绝对路径
│   │   └── generated/prisma-postgresql/{index,edge,wasm}.js    # [MODIFY] 同上
│   ├── scripts/
│   │   ├── verify-native-live.ts     # [MODIFY] 模拟仓库名、标题与 mention
│   │   └── recover-reserved-tasks.ts # [MODIFY] 提示文案品牌名
│   └── test/
│       ├── config.test.ts            # [MODIFY] 配置测试中的默认目录与环境变量断言
│       ├── cli-config.test.ts        # [MODIFY] 配置发现测试中的 OPENSUPERAGENT_* 键与目录
│       ├── adapters.test.ts          # [MODIFY] 渠道适配器测试中的标记与环境变量
│       ├── settings.test.ts          # [MODIFY] mention 断言改为 @whiteagents
│       ├── remote-skills.test.ts     # [MODIFY] 跳过安装环境变量键
│       ├── mcp.test.ts               # [MODIFY] 临时目录前缀
│       ├── mcp-stateless.test.ts     # [MODIFY] MCP client name 断言
│       ├── feishu-setup.test.ts      # [MODIFY] 飞书 source/bot 名称断言
│       └── helpers/{pizza,pi}.ts     # [MODIFY] 测试夹具中的旧名
├── frontend/
│   ├── index.html                    # [MODIFY] 页面 title 改为 whiteAgents
│   ├── README.md                     # [MODIFY] 前端文档标题
│   └── src/
│       ├── i18n.ts                   # [MODIFY] LANGUAGE_STORAGE_KEY 改为 whiteagents.language
│       ├── App.tsx                   # [MODIFY] 品牌展示文案改为 whiteAgents
│       └── components/AdapterSettings.tsx # [MODIFY] mention placeholder 改为 @whiteagents
└── e2e/
    ├── fixtures.ts                   # [MODIFY] localStorage 键改为 whiteagents.language
    └── TEST_POINTS.md                # [MODIFY] 测试说明中的 localStorage 键
```

## Key Code Structures

无需新增接口或类型；仅保持现有常量与协议字符串在前后端一致，例如 `DEFAULT_DATA_ROOT`、`defaultConfigDir()`、`LANGUAGE_STORAGE_KEY`、MCP clientInfo `name`、GitHub 回显标记与 `settings.mention` 默认值。