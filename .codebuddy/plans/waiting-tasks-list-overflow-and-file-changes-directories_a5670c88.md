---
name: waiting-tasks-list-overflow-and-file-changes-directories
overview: 修复 WaitingTasks 左侧任务列表内容溢出边框，并让「文件变更」区展示未跟踪目录下的具体文件而不是目录名。
todos:
  - id: fix-session-list-overflow
    content: 修复 styles.css 中左侧任务列表内容溢出边框问题
    status: completed
  - id: expand-untracked-files
    content: 调整 workspace-view.ts 的 git 参数以展开未跟踪目录为具体文件
    status: completed
  - id: add-workspace-changes-test
    content: 在 workspace-view.test.ts 补充未跟踪目录展开为文件的测试并校验
    status: completed
    dependencies:
      - expand-untracked-files
---

## 产品概述

修复 WaitingTasks 页面两处展示异常，使信息完整、准确地呈现在面板内。

## 核心功能

- 左侧「待处理任务」列表项内容不再溢出面板边框：目标标题、Agent 回复摘要、任务 ID 与时间等文字始终约束在列表项边框内，超长文本自动换行或截断。
- 「文件变更」区只展示具体变更文件及其 Git 状态：未跟踪目录（如 `doc`）展开为其下的文件（如 `doc/requirements.md`），不再显示单独的目录条目，文件可直接预览内容。

## 技术栈

沿用现有工程栈：前端 React + TypeScript + `frontend/src/styles.css`；后端 Node.js + TypeScript + 原生 HTTP API；测试 `node:test` + `tsx`。不引入新依赖，不新增后端 API。

## 实现思路

两个问题分别定位为「CSS 约束缺失」与「后端 Git 参数导致目录折叠」，均做最小化修复。

关键决策与权衡：

1. 左侧列表溢出采用纯 CSS 修复，不动组件结构。根因是 `.aichat-session`（grid）及其 flex 子项默认 `min-width: auto`，配合 `-webkit-line-clamp` 无法打断无空格长串（路径/英文串），导致子项被撑破溢出边框。方案为给相关元素补 `min-width: 0` 与 `overflow-wrap: anywhere`，并给列表容器加 `overflow-x: hidden` 兜底。该方式不影响正常短文本的现有视觉效果。
2. 文件变更显示目录的根因是 `readChanges()` 使用 `--untracked-files=normal`，Git 会把整个未跟踪目录折叠成一条 `?? doc/` 记录。改为 `--untracked-files=all` 后 Git 直接返回目录下每个文件，前端无需改动即可按既有 `path + status` 展示。不新增 API、不做前端目录聚合，避免额外复杂度。
3. 不改 `WorkspaceChangeView`/`WorkspaceSnapshot` 等类型契约，前端 `WorkspaceFileList` 已按 `path` 与 `status` 渲染，天然兼容。

## 实现要点

- `git status --porcelain -z --untracked-files=all` 仍以 `\0` 分隔多条记录，现有解析循环（`parts` 遍历、R/C 取目标路径、`gitPath` 转换）无需改动即可正确处理展开后的文件。
- `workspaceFile()` 对 `status` 含 `?` 的未跟踪文件直接读取文件内容；展开后 `path` 为具体文件，预览链路保持可用。
- CSS 修改精准作用于左侧列表：`.aichat-session-list`、`.aichat-session` 及其子项 `.aichat-session-top`、`.waiting-session-question`、`.aichat-session-meta`、`.aichat-session-top strong`；全局 `box-sizing: border-box` 已生效，无需调整尺寸计算。
- 性能与可靠性：`--untracked-files=all` 的返回条目数等于实际未跟踪文件数，复杂度 O(未跟踪文件数)；通常 `.gitignore` 已排除 `node_modules` 等大目录，影响可控。Git 命令仍为一次性调用，轮询刷新频率不变。

## 目录结构

```
d:/my_git/opensuperagent/
├── frontend/src/
│   └── styles.css                     # [MODIFY] 修复 WaitingTasks 左侧任务列表溢出：给 .aichat-session-list 加 overflow-x:hidden；给 .aichat-session 及其子项补 min-width:0；给标题/摘要文本补 overflow-wrap:anywhere，确保长串在边框内换行或截断。
└── backend/
    ├── src/api/workspace-view.ts      # [MODIFY] readChanges() 的 git status 参数由 --untracked-files=normal 改为 --untracked-files=all，使未跟踪目录展开为具体文件记录，其余解析逻辑不变。
    └── test/workspace-view.test.ts    # [MODIFY] 在既有 git changes 测试中新增用例：创建未跟踪的 doc/requirements.md，断言 changes 含 doc/requirements.md 且不含目录 doc，isUntracked 为 true。
```

## 关键代码结构

`readChanges()` 中仅需替换 Git 参数（保持现有解析循环不变）：

```
runGit(root, ["status", "--porcelain", "-z", "--untracked-files=all"])
```