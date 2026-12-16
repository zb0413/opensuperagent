---
name: waitingTasks handoff 先 complete 再 handoff
overview: 仅调整 WaitingTasksPage 的 Hand off 弹窗提交流程：复用 Confirm and forward 的 handoff 请求先把 waiting 任务置为 completed，再按所选团队发起正式 handoff；其他 handoff 调用点与后端逻辑保持不变。
todos:
  - id: implement-complete-then-handoff
    content: 修改 WaitingTasksPage.tsx 的 submitHandoff()，先调用 confirm 同款请求完成源任务再按所选团队转交，保留状态、通知与错误处理
    status: completed
  - id: verify-handoff-flow
    content: 运行前端 typecheck 与 build、后端 handoff 测试，并确认 Confirm and forward 与 Details.tsx 转交未受影响
    status: completed
    dependencies:
      - implement-complete-then-handoff
---

## 用户需求

`#waitingTasks` 页面中，Hand off 弹窗的转交操作需要先执行 complete 动作，再执行 handoff。其他 handoff 处理逻辑不受影响。

## 澄清结论

- 改造目标：仅 Hand off 弹窗对应的 `submitHandoff()`。Confirm and forward 按钮走 `confirm()`，保持现有逻辑不变。
- 实现方式：复用 Confirm and forward 所使用的同一请求完成 complete 步骤，不新增接口、标记或后端逻辑。

## 产品概述

等待任务页的手动转交流程增加一步"先完成当前任务"：用户选择目标团队并确认后，系统先把处于 waiting 的源任务结束为 completed，再向所选团队发起正式转交。页面加载状态、成功提示、弹窗关闭与列表刷新保持原样。

## 核心功能

- Hand off 弹窗确认时，先按 Confirm and forward 的请求完成源任务，再按所选团队转交。
- 两步严格顺序执行；任一步失败则中止并沿用现有错误提示。
- Confirm and forward、详情面板 handoff、worker 触发的 handoff 行为完全不变。

## 技术栈

- 前端：React 19 + TypeScript + Vite（现有栈）。
- 后端：Node.js + TypeScript；本次不改动后端、API 定义、本地化文案或样式。

## 实现方案

仅修改 `d:/my_git/opensuperagent/frontend/src/pages/WaitingTasksPage.tsx` 的 `submitHandoff()`：

1. 在现有 `api.handoff(activeId, { targetDefinition: team.definitionId })` 之前，先 `await api.handoff(activeId)`，该请求与 `confirm()` 中的 complete 请求完全一致。
2. 复用现有 `handoffSubmitting` 加载状态、`waiting.handoffSubmitted` 成功提示、`setHandoffOpen(false)` 和 `refresh()`。
3. 两步放在同一 try/catch 中，沿用 `notify(e instanceof Error ? e.message : String(e), true)` 错误处理。

关键决策与理由：

- 复用后端已有的延迟确认路径（waiting 转 completed）作为 complete 步骤，不新增接口、不改后端门控，改动面最小，其他调用方零影响。
- 直接调用底层 `api.handoff(activeId)` 而非 `confirm()` 函数：`confirm()` 自带 `confirming`、`sending`、`answersReady` 守卫与额外通知，直接调用会产生重复提示且可能被跳过。

## 实施要点

- 必须严格串行：第一步完成后才发起第二步，避免后端出现状态竞态。
- 保留 `handoffSubmitting` 守卫，覆盖两步等待过程，防止重复提交。
- 不触碰 `confirm()`、`openHandoff()`、`api.ts`、`Details.tsx`、本地化文件与后端服务。
- 幂等说明：完成步骤使用源任务 result 中的延迟目标；若所选团队与其一致，后端按幂等键去重返回 `created=false`，不产生重复转交；若不一致则会产生两条转交触发，这是复用 Confirm and forward 作为完成步骤的固有语义，符合用户选择，需在验收时确认符合预期。
- 性能：仅在用户显式点击弹窗确认时增加一次串行 POST，不影响轮询、不新增状态或渲染开销。

## 架构设计

无需新增架构。仅调整单个页面组件的提交函数，保持现有"前端调用 API 到后端 HandoffService 路由"的数据流不变。

## 目录结构

```
d:/my_git/opensuperagent/
└── frontend/src/pages/
    └── WaitingTasksPage.tsx  # [MODIFY] submitHandoff()（约323-337行）：在目标团队 handoff 前插入与 confirm() 相同的 api.handoff(activeId) 完成步骤；保持加载态、通知、弹窗关闭、刷新与错误处理不变。confirm() 及其他函数不动。
```