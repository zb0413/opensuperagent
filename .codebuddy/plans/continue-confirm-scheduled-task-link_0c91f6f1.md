---
name: continue-confirm-scheduled-task-link
overview: 让 Details 的「Continue this goal」和 Waiting 页的「Confirm and forward」（内联 confirm + 对话框 submitHandoff）在点击后立即禁用按钮并尽快创建 pending(Scheduled) 任务，随后在原按钮旁显示可点击的新任务链接；创建失败时恢复按钮状态。复用 AiChatPage 的 waitForTask 模式。
todos:
  - id: extract-waitfor-task
    content: 提取 waitForTask 到共享 lib，并让 AiChatPage 复用
    status: completed
  - id: add-i18n-and-styles
    content: 新增中英文链接文案与 styles.css 链接样式
    status: completed
  - id: details-continue
    content: 改造 Details.tsx Continue：即时禁用、等待新任务、显示链接、失败恢复
    status: completed
    dependencies:
      - extract-waitfor-task
      - add-i18n-and-styles
  - id: waiting-confirm-handoff
    content: 改造 WaitingTasksPage 的 confirm 与 submitHandoff，稳定位置显示新任务链接
    status: completed
    dependencies:
      - extract-waitfor-task
      - add-i18n-and-styles
  - id: verify-build-and-flows
    content: 验证前端构建及两条新交互流程
    status: completed
    dependencies:
      - details-continue
      - waiting-confirm-handoff
---

## 产品概述

对「Continue this goal」与「Confirm and forward」两个操作的交互进行优化：点击后立即给出响应并快速创建处于「已调度/Scheduled」状态的新任务，并在原按钮附近展示可点击的新任务链接。

## 核心功能

- 点击操作按钮后立即禁用，防止重复提交；创建成功保持禁用，失败时恢复按钮状态。
- 尽快创建 pending（界面显示「已调度/Scheduled」）状态的新任务，并在按钮旁就地显示指向新任务的链接。
- 点击链接打开新任务详情，不自动关闭当前面板。
- 新建任务沿用现有「已调度」状态展示，无需新增任务状态；参考 new goal 的响应模式。

## 技术栈

- 前端：React + TypeScript，组件本地状态用 `useState`/`useCallback`，无 Redux。
- 国际化：`useLocale()` + `frontend/src/locales/en.ts`、`zh.ts` 扁平 key。
- 样式：全局 `frontend/src/styles.css`。
- 无需改动后端。

## 实现思路

复用 AiChatPage 的 `waitForTask(triggerId)` 轮询模式（最多 12 次 × 300ms，按 `task.originTriggerId === triggerId` 匹配），提取到共享 lib 供三处复用，避免重复代码。三个动作统一为：同步禁用按钮 → await API → 取得 trigger id → `waitForTask` 定位新任务 → 保存 `createdTask` state → 渲染链接；catch 分支恢复按钮态并报错。

关键决策：`continueTask` 仅返回 `IngressResult`（trigger.id，无 taskId），`handoff` 仅返回 `triggerId`（无 taskId），故必须用 `waitForTask` 轮询定位新任务；后端新任务 status 天然为 `pending`（显示为 Scheduled），因此无需后端改动。

性能：轮询上限约 3.6s，按钮禁用阻止并发轮询；`createdTask` state 最小化，避免多余重渲染。

## 实现注意事项

- 立即响应：`setBusy`/`setConfirming`/`setHandoffSubmitting` 必须在任何 `await` 之前同步调用，按钮即时显示 spinner。
- 失败恢复：仅在 catch（及 `waitForTask` 超时）恢复按钮态；成功路径保持禁用，不再 `finally` 无条件恢复。
- 链接位置：Waiting 页 `confirmTask` 后源任务变 completed，会被 `queueTasks`（仅 waiting/active）过滤，原内联按钮区消失；链接需放在稳定位置（头部 `.aichat-thread-actions` 或页面级提示条），内联 confirm 与对话框 submitHandoff 共用同一 `createdTask` state。
- Details 成功路径去掉 `onClose()`，否则链接不可见；链接点击调 `onSelect({ kind: "task", id })`（Details）或 `onTask(id)`（Waiting）。
- 切换任务时重置 `createdTask`（`useEffect` 监听 `selection`/`activeId`），避免显示上一个任务的链接。
- 错误处理复用现有 `notify`，不打印敏感信息。

## 架构设计

三个 UI 入口共享一个纯函数 `waitForTask`，各自维护最小 `createdTask` state：

- `wait-for-task.ts`（纯数据层）→ 被 `AiChatPage`、`Details`、`WaitingTasksPage` 共同调用。
- `Details`：Continue 按钮 → api.continueTask → waitForTask → 就地显示链接 → onSelect 打开详情。
- `WaitingTasksPage`：confirm / submitHandoff → api.handoff → waitForTask → 稳定位置显示链接 → onTask 打开详情。
- 后端 API 与状态模型保持不变，`pending` 由现有 `Status` 组件呈现。

## 目录结构

本次仅修改前端，无后端变更。

```
frontend/src/
├── lib/
│   └── wait-for-task.ts          # [NEW] 导出 waitForTask(triggerId): Promise<Task | null>，轮询 api.tasks() 按 originTriggerId 匹配新任务；沿用 AiChatPage 现有实现。
├── pages/
│   ├── AiChatPage.tsx            # [MODIFY] 删除本地 waitForTask 定义，改为从 lib 导入，保持 new goal 行为不变。
│   └── WaitingTasksPage.tsx      # [MODIFY] 改造 confirm()/submitHandoff()：即时禁用、waitForTask 定位新任务、失败恢复；新增 createdTask state 并在头部/提示条稳定位置渲染可点击链接，点击调 onTask；切换任务时重置。
├── components/
│   └── Details.tsx               # [MODIFY] 改造 Continue 按钮 handler：即时 busy、waitForTask 定位新任务、成功不 onClose、失败恢复；新增 createdTask state 在 terminal-note 区渲染链接，点击调 onSelect({kind:"task",id})。
├── locales/
│   ├── en.ts                     # [MODIFY] 新增新任务链接文案（如 common.newTaskLink: "New task {{v0}} — open"），可复用 status.pending=Scheduled。
│   └── zh.ts                     # [MODIFY] 新增对应中文文案（如 "新任务 {{v0}} — 打开"）。
└── styles.css                    # [MODIFY] 新增 created-task 链接区样式（图标、hover、spin），复用 .aichat-thread-actions/.waiting-confirm/.terminal-note 视觉风格。
```

## 关键代码结构

```ts
// frontend/src/lib/wait-for-task.ts
export async function waitForTask(triggerId: string): Promise<Task | null>;
```