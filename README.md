# OpenSuperAgent

**DeepSeek Super-agent 开源落地实现。**

[English](README.en.md) | [简体中文](README.md)

受 DeepSeek Harness 团队[《Super-agent 设计探索：迈向更自主的 Agent 系统》](https://mp.weixin.qq.com/s/zoS7GlReWPhfCjENGxXCdg)的启发，肝了 OpenSuperAgent：一个可自部署的 Super-agent 开源落地实现。

希望它能接住日常工作里的消息，记住任务的来龙去脉，并行把事情往前推。你提出需求、补充方向，在需要时查看进展、验收结果。

项目还在早期，欢迎一起探索和改进。

![flow](./resource/flow.png)

## 项目结构

- `backend/`：CLI、API、任务运行时、测试、种子数据与默认配置；构建产物在 `backend/dist`。
- `frontend/`：React / Vite 控制台；构建后写入 `backend/dist/frontend`，由后端统一提供静态页面。
- `scripts/`：根项目脚本，负责开发启动与发布校验。

## 试试看

需要 **Node.js >= 22.19.0**，以及可用的模型 API。

```sh
npm install -g opensuperagent
opensuperagent init
opensuperagent serve
```

打开 [http://127.0.0.1:7420](http://127.0.0.1:7420)，在 **系统设置 → 模型与 Provider** 中添加服务、API Key 和模型，并配置 Router 与 Worker 的模型路由，即可提交第一个任务。


## 按你的方式扩展

内置开发、需求、发布监控三个团队，覆盖功能开发、测试驱动、文档、需求分析与发布运维等任务。你也可以定义自己的角色和工作方法：

| 扩展 | 从这里开始 |
| --- | --- |
| Worker：角色、工具权限与模型 | [`backend/teams/developer/definitions`](backend/teams/developer/definitions)（支持 `.yaml`/`.yml`/`.json`，同名 YAML 优先） |
| Skill：可复用的操作说明与资源 | [`backend/teams/developer/skills`](backend/teams/developer/skills)（`SKILL.md` frontmatter 可用 `skill.yaml` 覆盖） |
| Team：worker 分组与远程技能 | [`backend/teams`](backend/teams)（developer 负责开发、devops 负责发布监控运维、requirements 负责需求分析；每个 pack 用 `team.yml` 或 `config.yml` 声明） |
| 实例配置 | [`backend/config.example.yaml`](backend/config.example.yaml) |

```sh
opensuperagent def import ./my-worker.yaml
opensuperagent skill import ./my-skill
```

Worker 定义同时支持 YAML 与 JSON；当同名文件并存（如 `backend.yaml` 与 `backend.json`）时，YAML 优先。不同文件 ID 冲突时，YAML 定义最后导入并覆盖 JSON 定义。Skill 目录下的 `skill.yaml`/`skill.yml` 可覆盖 `SKILL.md` frontmatter 中的 `name` 与 `description`。

Team pack 可在自己的 `config.yml` 中声明 `remoteSkills`，例如 `backend/teams/requirements/config.yml` 会从 `mattpocock/skills` 安装 `grill-with-docs`、`grilling` 和 `domain-modeling`。`init` / `serve` 启动时自动执行 `npx skills add`，把技能安装到该 pack 的 `skills/` 目录并写入技能目录；已有 lock 时会跳过重复下载，`OPENSUPERAGENT_SKIP_REMOTE_SKILL_INSTALL=1` 可在离线或测试环境跳过安装。技能是否对某个 Worker 可见仍由该 Worker 定义中的 `skills` 白名单决定。

实例配置中的 `works` 是 Worker 白名单：只有列出的定义 ID 才会出现在 Router 的可选列表、API 与控制台中并被执行；留空或未配置则不启动任何 Worker。`backend/config.example.yaml` 默认列出全部 10 个内置 Worker，按需删减即可停用对应角色。修改后需重启进程。

执行引擎通过 `agent_type` 选择，支持 `pizza`（默认）与 `pi`（内嵌 Pi Agent SDK）。`supervisor.agent_type` 是全局默认值；Router、Watchdog 可分别在 `router.agent_type`、`watchdog.agent_type` 覆盖，Worker 定义也可声明自己的 `agent_type` 覆盖全局值（角色值 → 全局值 → `pizza`）。Pi 模式下，定义中的 `tools` 映射为 Pi 的文件工具，`skills` 由 Pi 技能机制加载，`cli.allowShell` 决定是否启用 `bash`/`powershell`，结果通过结构化 `_submit_result` 工具提交。旧配置中的 `agent.engine` 仅在新字段缺省时生效。切换引擎后需重启进程。

MCP 服务采用「全局注册 + Worker 引用」：`backend/config.yaml` 的 `mcpServers` 集中声明服务，支持 `stdio`（本地命令）与 `http`/`sse`（远程端点）两种传输；Worker 定义通过 `mcpServers: [服务名]` 引用，并可用 `mcpTools: { 服务名: [工具名] }` 限定可用工具（省略则允许该服务全部工具）。发现的工具以 `mcp__<服务名>__<工具名>` 命名，pizza 与 pi 两种运行时均可直接调用；连接失败只影响对应服务，其他工具照常工作。密钥请用 `${ENV_VAR}` 引用，控制台「系统设置 → MCP 服务」只读展示注册状态与工具清单，修改配置后需重启进程。示例：

```yaml
mcpServers:
  - name: filesystem
    transport:
      type: stdio
      command: npx
      args: ["-y", "@modelcontextprotocol/server-filesystem", "/workspace"]
  - name: remote-tools
    transport:
      type: http
      url: https://mcp.example.com/mcp
      headers:
        Authorization: "Bearer ${MCP_REMOTE_TOKEN}"
```

```yaml
# worker 定义
mcpServers: [filesystem]
mcpTools:
  filesystem: [_read]
```

Worker 的文件读写、编辑、技能访问与 shell 命令默认在 [AgentOS](https://github.com/rivet-dev/agentos) 进程内 VM 中执行，不再直接操作宿主进程。`backend/config.yaml` 的 `execution.sandbox` 控制该行为：`provider: agentos` 为默认值，`failClosed: true` 表示 VM 创建失败时会话直接报错，不回退到本地 shell。`workspaceMount`（默认 `/workspace`）以可写方式挂载当前任务工作区，`skillsMount`（默认 `/skills`）以只读方式挂载任务技能快照，`vmRoot`、`commandTimeoutMs` 与 `envAllowlist` 分别控制 VM 家目录、命令超时和传入 VM 的环境变量白名单。任务结束或会话关闭时会释放对应 VM。Router 与 Watchdog 当前没有 Worker 工具，不会启动 VM。AgentOS 需要对应平台的原生 sidecar；0.4.x 仅发布 linux-x64-gnu / linux-arm64-gnu / darwin-x64 / darwin-arm64，Windows 需通过 WSL 运行或自行构建并指定 `AGENTOS_SIDECAR_BIN`。若自动安装不可用，也可设置 `AGENTOS_SIDECAR_BIN` 指向 sidecar 可执行文件。`OPENSUPERAGENT_AGENTOS_TEST_MODE=1` 仅用于测试替身，生产环境设置会直接报错。

模型可在实例配置中声明：顶层 `providers` 定义 provider 列表（name / protocol / baseUrl / apiKey / models / maxTokens / contextWindow / temperature / topP / samplingParams，密钥推荐用 `${ENV_VAR}` 引用），其中 `name` 标识 provider，`models` 中的名字供其他模块引用；`router` / `watchdog` / `worker` 用 `provider`（provider 的 name 或派生 id）+ `model` 定位模型；省略 `provider` 时按模型名在所有 provider 中查找。`temperature`（0–2）、`topP`（0–1）与 `samplingParams`（额外请求字段，如 `top_k`、`repetition_penalty`）组合为模型采样参数，`samplingParams` 中的同名项优先。`router.model_params`、`watchdog.model_params`、`worker.model_params` 可分别覆盖 provider 级参数（相同字段结构），仅显式填写的字段生效。启动时仅把尚未配置的 provider 与模型路由写入数据库，控制台已配置的保持不变；Watchdog 未指定模型时回退 Router 模型。也可继续在 Web 控制台的「系统设置 → 模型与 Provider」中配置。修改后需重启进程。

`router.max_calls`（默认 16）和 `worker.max_calls`（默认 40）限制单个 Run 内的模型调用次数，必须是正整数；Watchdog 与 Router 共用该上限。Worker 定义（definitions 下的 YAML）可用 `max_calls` 覆盖全局 worker 预算，仅对该定义的任务生效，非法值会在导入时拒绝。这是防止 Agent 循环的**内部预算**，不是服务商的 API 限流：它不会改变请求频率，也不能解决 HTTP 429（限流错误会显示为 `Model rate limited (429)`）。触发 `Model call budget exceeded (N)` 时应缩小任务范围或适当调大该值，修改后需重启进程。

预算耗尽时系统会把工作区中已完成的文件登记为成果物并写入任务结果，任务进入 `failed` 终态但成果仍可从工作区读取。点击「继续这个目标」会通过 `/api/tasks/:id/continue` 创建续接任务：新旧任务共用 `sourceTaskId / parentTaskId / traceId` 链路，triage 只做中转（目标 worker 由系统按原任务强制回填），新任务工作区会复制原任务成果物并在目标提示中要求接着做而不是重新开始。

### 上下文限制与占用治理

模型的 `contextWindow` / `maxTokens` 默认由系统在创建会话时从 provider 的 `GET /models` 自动探测（探测值优先，其次 provider/role 的手工配置，最后回退 `contextWindow: 128000` / `maxTokens: 8192`）。探测失败会静默回退，不影响运行；不同 provider 的上下限字段（如 `context_length`、`max_input_tokens`、`max_output_tokens`、`maxTokens` 等）会被统一解析。日志与事件中的 `limitSource` 会标明来源（`probe` / `config` / `default`）。其中 `contextWindow` 是输入上下文上限，`maxTokens` 是单次响应输出上限，二者不可混用。

`backend/config.yaml` 的 `context_limits` 控制治理策略：`probeEnabled`（是否探测）与 `probeCacheTtlMs`（探测缓存，默认 1 小时）决定模型能力的获取；`tokensPerChar`（默认 0.35）是把已组装提示文本换算成 token 的启发式比例，用于占用估算；`compactionThresholdRatio`（默认 0.8）表示估算占用达到上限的 80% 时触发上下文压缩——系统把工作区事实、决策、踩坑记录与当前待办聚合成一张「压缩卡」，持久化到工作区记忆并注入 system prompt，标记更早的历史已被取代。若 SDK 提供了真实 token 用量，事件会 opportunistic 捕获并优先用于占比计算。

每次 Run 结束会把占用指标写入 `Run.inputTokens / outputTokens`，并通过事件流发出 `context_usage`（估算/真实用量、占比、上限来源、是否压缩）与 `context_compaction`（触发占比、压缩卡记忆键）。当模型响应以 `stop_reason=length` 结束时（这是**响应输出达到 `maxTokens`**，不代表输入上下文窗口耗尽），系统不会让 Run 失败：会自动构建并持久化压缩卡（聚合工作区事实、决策、踩坑与当前待办），随后以 `kind: warning` 的 journal 事件通知 UI，并按任务作用域写入任务事件流；Run 以压缩后的状态正常收尾，不会在当前 SDK 会话内重发请求，后续任务可通过「继续这个目标」继承压缩状态。`warning` 事件的 `ratio` / `inputRatio` 只表示输入上下文占用，`reason=response_length` 用于区分原因。`onOverflow` 配置项已弃用并被忽略（保留以兼容既有配置，默认 `resume`），不再提供阻断行为；`sessionRotation` 为保留开关，默认关闭。`context_usage` / `context_compaction` 事件结构保持不变。

模型流式响应的 SSE 帧会在进程内被规范化并逐帧校验（忽略心跳/注释、合并多行 `data:`、检查终止符），单帧或整段响应超限、JSON 格式异常或流提前结束时，会在不重放任何已执行工具副作用的前提下幂等重试该次模型请求（默认最多 2 次重试，短退避），重试后的干净流再交回 Agent SDK。重试耗尽则回退到既有失败处理路径，并通过 `kind: warning` 的 journal 事件记录 `reason=malformed_sse_retry` / `malformed_sse_exhausted`、尝试次数与原因（不含原始 SSE 内容），不会直接触发 triage handoff。需要排查时可通过环境变量 `OPENSUPERAGENT_LLM_SSE_GUARD=0` 临时关闭该保护层。

存储默认使用 SQLite，数据库文件位于 `<data_root>/state.sqlite`。切换到 PostgreSQL 时，在配置文件中设置：

```yaml
database:
  provider: postgresql
  url: postgresql://user:password@localhost:5432/opensuperagent
```

也可通过 `OPENSUPERAGENT_DB_PROVIDER`（`sqlite` / `postgresql`）与 `DATABASE_URL` 环境变量覆盖。迁移在 `init` / `serve` 启动时自动执行，无需手动建表；两套 provider 的迁移脚本位于 `backend/prisma/{sqlite,postgresql}/migrations`。升级不兼容旧版 SQLite 数据文件，升级后请重新 `init`。

默认配置与运行数据保存在 `~/.opensuperagent`，可通过 `--config <路径>` 指定配置文件。

所有 CLI 命令（包括 `init`）按以下优先级选择配置：`--config <路径>` > `OPENSUPERAGENT_CONFIG` > 当前目录的 `config.yaml` > `~/.opensuperagent/config.yaml`。显式指定的配置文件不存在，或 `--config` 缺少路径时，命令会报错退出；只有未指定且未发现配置时，`init` 才创建默认配置。

## 本地开发

```sh
npm ci
npm run dev
```

`npm run dev` 会先为 `backend` 和 `frontend` 安装依赖，再并行启动后端（`127.0.0.1:7420`）与前端开发服务器（`http://localhost:5173`）。启动时会自动读取项目根目录的 `.env` 和 `.env.local`（`.env.local` 优先），供前后端进程使用；已在 shell 中设置的环境变量不会被覆盖。也可以单独运行 `npm run dev:backend` 或 `npm run dev:frontend`。

检查与构建：`npm run typecheck`、`npm --prefix frontend run lint`、`npm test`、`npm run build`。

欢迎带着自己的工作场景来试用、提 [Issue](https://github.com/thefullgc/opensuperagent/issues) 或贡献代码，一起把这套思路打磨成好用的工具。

## 许可证

[Apache License 2.0](LICENSE) · Copyright 2026 OpenSuperAgent contributors.
