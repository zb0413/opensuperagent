---
name: fix-self-check-results
overview: 修复系统自检结果不回显的问题：StrictMode 开发模式下卸载清理把取消标记永久置为 true，导致请求返回后的 setState 全被跳过；在 effect 挂载时重置标记并补充验证。
todos:
  - id: fix-self-check-cancellation
    content: 修复 SelfCheckPanel 请求取消与状态更新逻辑
    status: completed
  - id: extend-self-check-api
    content: 为 api.selfCheck 增加可选 AbortSignal 参数
    status: completed
  - id: verify-self-check-build
    content: 运行前端构建和 lint 验证
    status: completed
    dependencies:
      - fix-self-check-cancellation
      - extend-self-check-api
  - id: verify-self-check-ui
    content: Use [skill:playwright-cli] to verify self-check result rendering
    status: completed
    dependencies:
      - verify-self-check-build
---

## 产品概述

修复系统设置页「系统自检」结果不回显的问题，保持原有页面样式和交互不变。

## 核心问题

- 点击「运行自检」后，后端报告未渲染到页面。
- 按钮可能停留在「检查中…」状态，未能恢复到「运行自检」。

## 期望结果

- 请求成功后显示总体状态、检查时间、逐项状态、详情、耗时和错误信息。
- 请求失败时显示错误提示，按钮正确恢复。
- 切换标签页或重复运行时不出现旧结果覆盖新结果。

## 技术栈与约束

- 沿用 React 19、TypeScript、Vite 和现有 `api.req` 请求封装。
- 沿用项目已有的 `AbortController` 取消模式（参考 `frontend/src/pages/RouterPage.tsx:74-92`）。
- 不修改后端接口、后端测试、i18n 文案和样式。

## 实施方案

已确认根因在 `frontend/src/components/SelfCheckPanel.tsx:19-37`：组件只设置卸载清理中的 `cancelled.current = true`，而应用根节点启用 StrictMode（`frontend/src/main.tsx:8-14`）。开发模式下 StrictMode 会挂载、卸载、再挂载组件，ref 对象保持不变，导致再次挂载后 `cancelled.current` 仍为 `true`，请求返回后的 `setReport`、`setError`、`setBusy(false)` 全部被跳过。

采用每次运行创建独立 `AbortController` 的方案，而不是单纯重置布尔标记：

- 在 `SelfCheckPanel` 中用 ref 保存当前控制器，卸载时调用 `abort()`。
- 每次点击运行时先取消上一次请求，再创建新的控制器。
- 请求携带 `signal`，返回后若 `signal.aborted` 为 true 则忽略结果和错误。
- 仅在未取消时更新 `report`、`error` 和 `busy`。
- 修改 `frontend/src/api.ts:538-542`，让 `api.selfCheck` 接受可选 `AbortSignal` 并透传给 `req`，保持原有无参调用兼容。

## 实施说明

- 性能：不增加请求数量；取消过期请求可避免无用的状态更新和旧结果覆盖。
- 错误处理：真实请求失败继续进入现有 `.error-banner`；AbortError 被静默忽略，不误报给用户。
- 影响范围：仅涉及系统自检面板和 API 方法签名；`signal` 为可选参数，不影响其他调用方。
- 验证：运行前端 `npm run build` 和 `npm run lint`，再用浏览器实际点击验证。

## 目录结构

```text
frontend/src/
├── api.ts                         # [MODIFY] selfCheck 方法增加可选 signal 参数，并透传至 req 的 RequestInit。
└── components/
    └── SelfCheckPanel.tsx         # [MODIFY] 用 per-run AbortController 管理请求生命周期，修复 StrictMode 下状态不更新问题。
```

后端 `backend/src/api/server.ts` 和 `backend/src/api/self-check.ts` 无需修改；上一轮后端测试已通过，接口本身可正常返回报告。

## Skill

- **playwright-cli**
- Purpose: 在浏览器中打开系统设置页，进入「系统自检」标签并点击运行，验证结果真实回显。
- Expected outcome: 页面显示总体状态、逐项检查结果和耗时；按钮从「检查中…」恢复为「运行自检」；控制台无新增异常。