---
name: dev-mjs-unified-console-logs
overview: 修改 `scripts/dev.mjs`，把 backend / frontend 两个子进程的 stdout/stderr 通过管道回传到 dev 进程，并按行添加来源前缀后输出到当前控制台；保留现有的依赖安装、健康检查、退出与信号处理逻辑。
todos:
  - id: add-log-forwarder
    content: 在 scripts/dev.mjs 新增按行日志转发函数
    status: completed
  - id: pipe-dev-children
    content: 在 track 接入转发并将前后端 stdio 改为 pipe
    status: completed
    dependencies:
      - add-log-forwarder
  - id: verify-dev-console
    content: 运行 npm run dev 验证日志、健康检查与 Ctrl+C 清理
    status: completed
    dependencies:
      - pipe-dev-children
---

## User Requirements

修改 `d:\my_git\opensuperagent\scripts\dev.mjs`，将前端和后端 dev 子进程的日志通过管道收集回当前 `dev.mjs` 进程，并统一输出到当前控制台。

## Product Overview

`npm run dev` 启动后，前端 Vite 与后端 dev 服务的运行日志会在同一个控制台中显示，并按来源区分，便于定位问题和观察启动状态。

## Core Features

- 捕获 backend / frontend 子进程的 stdout 与 stderr。
- 按来源添加 `[backend]` / `[frontend]` 前缀后转发到当前进程控制台。
- 保留现有依赖安装、后端健康检查、异常退出处理和 Ctrl+C 清理逻辑。

## Tech Stack Selection

- 沿用现有 Node.js ESM 脚本：`scripts/dev.mjs`。
- 使用内置 `node:child_process` 与 stream 能力，必要时加入 `node:string_decoder`。
- 不新增第三方依赖，不修改 backend / frontend 的 dev 脚本。

## Implementation Approach

当前前后端子进程使用 `stdio: "inherit"`，日志直接写到终端 fd，不经过 `dev.mjs`。方案是将两个子进程的 `stdio` 改为 `["ignore", "pipe", "pipe"]`，在统一的 `track(name, child)` 中注册 stdout/stderr 转发逻辑，把每个完整行加上来源前缀后写入当前进程的 stdout/stderr。

日志转发按行缓冲，保留原始 ANSI 内容，不清洗颜色码；stdout 写 `process.stdout`，stderr 写 `process.stderr`。这样既能集中显示，又能保留原来的错误流语义。依赖安装的 `run()` 仍保持 `stdio: "inherit"`，避免扩大改动范围。

## Implementation Notes (Execution Details)

- 在 `track()` 中第一时间接入转发，确保 backend 启动失败、健康检查完成前的日志也能显示。
- 使用 `StringDecoder` 或流编码处理跨 chunk 的 UTF-8 字符；按 `\n` 切行，流结束时 flush 残留内容。
- 仅修改 backend 与 frontend 两个 `spawn` 的 `stdio`，保留 `cwd`、`detached`、退出码处理和 `shutdown()`。
- 性能开销为 O(日志字节数)，内存占用约为单行最大长度，不做全量日志缓存。
- 不复用 `console.log` 逐行打印，避免额外格式化和重复换行；直接写入 `process.stdout.write` / `process.stderr.write`。

## Architecture Design

日志链路：

`backend/frontend dev child` → `stdout/stderr pipe` → `track(name, child)` → `forwardChildOutput(prefix, stream, sink)` → `dev.mjs process console`

`track()` 继续负责 error/exit 监听与异常退出联动，日志转发作为同一登记点的附加职责，避免新增独立生命周期管理。

## Directory Structure

```text
d:/my_git/opensuperagent/
└── scripts/
    └── dev.mjs  # [MODIFY] 新增按行日志转发函数；在 track 中接入 stdout/stderr 转发；将前后端 dev 子进程 stdio 由 inherit 改为 pipe。
```