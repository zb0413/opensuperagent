---
name: agentos-default-sandbox
overview: 将 OpenSuperAgent 的默认执行环境从宿主进程切换为进程内 AgentOS VM：Worker 的 shell、文件读写编辑、技能访问全部在 VM 内执行，配置写入现有 backend/config.yaml，AgentOS 不可用时失败关闭。
todos:
  - id: add-agentos-config
    content: 添加 AgentOS 依赖与 execution.sandbox 配置
    status: completed
  - id: implement-agentos-runtime
    content: 实现 AgentOS VM 生命周期与操作适配器
    status: completed
    dependencies:
      - add-agentos-config
  - id: integrate-pizza-sandbox
    content: 接入 Pizza 命令改写与 VM 工具
    status: completed
    dependencies:
      - implement-agentos-runtime
  - id: integrate-pi-sandbox
    content: 接入 Pi 自定义 VM 文件与 shell 工具
    status: completed
    dependencies:
      - implement-agentos-runtime
  - id: align-command-runner
    content: 改造 CommandRunner 使用 AgentOS 执行
    status: completed
    dependencies:
      - implement-agentos-runtime
  - id: verify-and-document
    content: 补充运行时测试并更新文档
    status: completed
    dependencies:
      - integrate-pizza-sandbox
      - integrate-pi-sandbox
      - align-command-runner
---

## User Requirements

将 OpenSuperAgent 的默认执行环境切换为 AgentOS 进程内 VM。Agent 的 shell 命令、文件读取、写入、编辑和技能访问不再直接操作宿主进程，而是在 AgentOS VM 中执行。

## Product Overview

配置沿用现有 `config.yaml`，默认启用 AgentOS，并在示例配置中提供完整参数。AgentOS 不可用时必须失败关闭，不允许回退到本地 shell 或宿主文件工具。

## Core Features

- 默认使用 AgentOS VM 作为 Worker 执行环境。
- shell、文件读写编辑、技能访问全部进入 VM。
- 保留现有 `_read`、`_write`、`_edit`、`_skill` 等命令名称。
- 在 `execution.sandbox` 中配置 AgentOS、超时、挂载路径和同步策略。
- VM 生命周期由会话管理，任务结束或会话关闭时释放。
- 系统控制命令如 `_submit_result` 保持现有语义。

## Tech Stack Selection

- 现有栈：Node.js 22、TypeScript、Zod、Pizza SDK、Pi Agent SDK。
- 新增依赖：`@rivet-dev/agentos-core`。
- 配置仍使用 YAML：`backend/config.yaml` 与 `backend/config.example.yaml`。
- 复用现有事件总线、Run/Session 生命周期、Worker 定义和工作区快照机制。

## Implementation Approach

采用“每会话 VM 加统一操作适配器”的方案。会话创建时启动一个 AgentOS VM，复用 `AgentOs.create()` 返回的句柄直到会话关闭。所有 Worker 工具通过适配器访问 VM 的文件系统、进程和网络能力。

关键决策：

- VM 按会话创建，不按命令创建，避免每条命令重复启动 VM，保留跨轮执行状态。
- Pizza 不能同名覆盖内置 `_read/_write/_edit/_skill`，因为 SDK 的 builtin 命令优先级最高且禁止 SDK 命令撞名。因此注册 `_osa_read`、`_osa_write`、`_osa_edit`、`_osa_skill`，并在 `cli.execute` 调用前把旧命令字符串改写为新命令，保持 Worker 定义和提示词兼容。
- Pi 可以用同名 `customTools` 覆盖内置工具，因此创建 AgentOS 背书的 `read`、`write`、`edit`、`bash`、`powershell` 工具并注入 `customTools`。
- 文件工具不再走宿主 SDK 内置实现，而是走 AgentOS `filesystem` API。
- shell 通过 AgentOS `process.exec` 与 `spawn` 执行，输出通过 `onData` 流式回传。
- 工作区与技能目录在 VM 创建时写入 VM 文件系统。若 AgentOS 提供 mount API，优先直接挂载；否则实现复制进 VM 与提交前差异同步回宿主。
- `_submit_result` 继续作为系统控制命令留在宿主侧，因为它负责更新 Run、Task 和通知状态，不应进入 VM。

性能与可靠性：

- VM 启动成本按会话摊销。
- 工作区初始化复杂度与文件数量成正比，后续可加入增量同步优化。
- shell 输出流式转发，避免一次性缓存大输出。
- 使用配置中的超时控制命令，超时后调用进程信号与 VM 清理逻辑。
- VM 创建失败、配置缺失或适配器初始化失败时直接抛错，禁止任何本地回退。

## Implementation Notes

- 配置默认 `provider: agentos`、`failClosed: true`。
- 不再使用宿主 `cmd.exe` 或 `/bin/sh` 执行 Worker shell 命令。
- Router、Watchdog 当前没有 Worker 工具，保持原有行为，不为它们启动 VM。
- VM 内环境变量只传配置白名单，避免泄露 API Key、Token 和宿主路径。
- 不在日志中打印完整密钥或大段命令输出，复用现有 `redact` 机制。
- 工作区路径校验在 AgentOS 适配层完成，防止绝对路径和符号链接逃逸。
- 为降低影响范围，不修改 Worker YAML 中的命令名，不改动任务状态机。

## Architecture Design

```mermaid
flowchart LR
  A["Worker Session"] --> B["Pizza cli 或 Pi tools"]
  B --> C["AgentOS 适配层"]
  C --> D["AgentOS VM 文件系统"]
  C --> E["AgentOS VM 进程"]
  C --> F["AgentOS VM 网络"]
  D --> G["工作区快照与技能快照"]
  G --> H["宿主任务 workspace"]
  C --> I["同步与清理"]
  I --> H
```

配置示例：

```
execution:
  exec_timeout_sec: 120
  default_deadline_sec: 1800
  sandbox:
    provider: agentos
    failClosed: true
    vmRoot: /home/agentos
    workspaceMount: /workspace
    skillsMount: /skills
    commandTimeoutMs: 120000
    syncBackOnWrite: true
    envAllowlist: [PATH, LANG, TERM]
```

## Directory Structure

```text
backend/
├── package.json                              # [MODIFY] 添加 @rivet-dev/agentos-core 依赖。
├── package-lock.json                         # [MODIFY] 更新 npm 锁文件。
├── pnpm-lock.yaml                            # [MODIFY] 更新 pnpm 锁文件。
├── config.yaml                               # [MODIFY] 增加 execution.sandbox.agentos 默认配置。
├── config.example.yaml                       # [MODIFY] 增加 AgentOS 配置示例与说明。
├── src/
│   ├── config.ts                             # [MODIFY] 用 Zod 扩展 execution.sandbox 配置结构。
│   ├── app.ts                                # [MODIFY] 将 sandbox 配置注入 AgentFactoryDeps。
│   ├── execution/
│   │   ├── agentos/
│   │   │   ├── vm.ts                         # [NEW] 封装 AgentOs.create、dispose 与会话复用。
│   │   │   ├── operations.ts                 # [NEW] 实现 Bash、Read、Write、Edit 的 AgentOS 操作适配器。
│   │   │   ├── workspace-sync.ts             # [NEW] 负责宿主工作区与 VM 文件系统之间的初始化和同步。
│   │   │   ├── path.ts                       # [NEW] 负责 VM 绝对路径规范化、工作区边界和错误处理。
│   │   │   ├── cli-commands.ts               # [NEW] 定义 Pizza 的 _osa_read/_osa_write/_osa_edit/_osa_skill 命令。
│   │   │   ├── pi-tools.ts                   # [NEW] 使用 Pi SDK 工厂创建 AgentOS 背书的自定义工具。
│   │   │   └── index.ts                      # [NEW] 统一导出 VM、适配器、同步和工具工厂。
│   │   └── runner.ts                         # [MODIFY] CommandRunner 在 sandbox 模式下改用 AgentOS，不再直接宿主 shell。
│   ├── session/
│   │   ├── factory.ts                        # [MODIFY] AgentFactoryDeps 增加 sandbox 配置并传给两个 facade。
│   │   ├── pizza-agent.ts                    # [MODIFY] 创建 VM，注入 SDK 命令与 shell.operations，改写旧命令。
│   │   ├── pi-agent.ts                       # [MODIFY] 创建 VM 并注入同名 read/write/edit/bash/powershell 工具。
│   │   └── native-worker-tools.ts            # [MODIFY] 扩展路径守卫以覆盖 SDK 命令和 VM 路径语义。
│   └── worker/
│       └── loop.ts                           # [MODIFY] 更新工具提示，说明文件与命令在 AgentOS VM 中执行。
├── test/
│   ├── agentos-sandbox.test.ts               # [NEW] 测试 VM 生命周期、适配器、失败关闭和同步。
│   ├── pizza-runtime.test.ts                 # [MODIFY] 验证命令改写、VM 文件工具和 shell 执行。
│   ├── pi-runtime.test.ts                    # [MODIFY] 验证自定义工具覆盖和 AgentOS 操作。
│   └── worker-tools-runtime.test.ts          # [MODIFY] 验证 _submit_result 与既有 Worker 行为未回归。
└── README.md                                 # [MODIFY] 描述 AgentOS 默认沙箱、配置项和限制。
```

## Key Implementation Constraints

- Pizza SDK 命令表优先级为 builtin、SDK、extension，且 builtin 名称不可被 SDK 命令覆盖，必须使用 `_osa_*` 加命令改写方案。
- Pi 的 custom tools 在 builtins 之后写入注册表，可用同名工具覆盖内置 `read`、`write`、`edit`、`bash`、`powershell`。
- VM 必须按会话复用，不能每条命令重建，否则性能和状态连续性都会受损。
- 所有文件写入和 shell 造成的变更必须在 `_submit_result` 前或会话关闭前同步回宿主任务工作区。