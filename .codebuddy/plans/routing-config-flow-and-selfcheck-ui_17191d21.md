---
name: routing-config-flow-and-selfcheck-ui
overview: Fix the model routing flow (config.yaml → database → UI) by expanding env placeholders in router/watchdog/worker config sections; move the RoutingEditor out of ModelSettings.tsx into SelfCheckPanel.tsx; render SelfCheckPanel directly on SystemPage (no tab); add per-worker-definition health checks to the backend self-check.
todos:
  - id: fix-config-env-expansion
    content: 修复 config.ts loadConfig：对 router/watchdog/worker 节展开 ${ENV}，打通 config.yaml→数据库→UI 种子链路
    status: completed
  - id: worker-health-check
    content: self-check.ts 新增 workerDefinitionChecks：按启用定义解析 profile 路由并只读统计活跃任务，接入 runSelfCheck
    status: completed
  - id: move-routing-to-selfcheck
    content: 将 RoutingEditor/ModelPicker 从 ModelSettings.tsx 移入 SelfCheckPanel.tsx，新增 settings/profiles/onSaved props
    status: completed
  - id: systempage-layout
    content: SystemPage 移除自检 tab 并常驻渲染 SelfCheckPanel，调整加载守卫，清理 locales 中 system.tabSelfCheck
    status: completed
    dependencies:
      - move-routing-to-selfcheck
  - id: verify-build-flow
    content: 运行前后端类型检查/构建，启动验证路由从 config.yaml 落库并在 UI 正确回显，自检含 Worker 健康项
    status: completed
    dependencies:
      - fix-config-env-expansion
      - worker-health-check
      - systempage-layout
---

## 产品概述

理顺模型路由的配置链路并重排系统页布局：路由配置从 `backend/config.yaml` 启动时正确写入数据库，并在 Web UI 中如实展示；模型路由编辑器从 `ModelSettings.tsx` 迁移到 `SelfCheckPanel.tsx`；自检面板常驻 `SystemPage` 页面主体（不再作为 tab）；自检报告新增 Worker 健康检查。

## 核心功能

- **路由链路修复**：`config.yaml` 中 `router`/`watchdog`/`worker` 的 `provider`/`model`（含 `${ENV}` 占位符）在启动时展开并 seed 进数据库（不覆盖控制台已有配置），UI 路由表单回显一致。
- **路由编辑器迁移**：`RoutingEditor` 与 `ModelPicker` 整体移入 `SelfCheckPanel.tsx`，保存逻辑（`PUT /api/settings/routing`）与交互不变；`ModelSettings` 仅保留 Provider 管理。
- **系统页布局**：移除“系统自检”tab，自检面板+路由编辑在 SystemPage 常驻渲染，任何 tab 下均可见。
- **Worker 健康检查**：自检报告为每个启用的 worker 定义输出一条健康项（profile 路由可解析性、该定义的活跃任务/运行状态），只读、不启动任务。

## 技术栈

- 后端：TypeScript + Node.js（≥22.19）+ Prisma（SQLite/PostgreSQL）+ `yaml` + `zod`
- 前端：React + TypeScript + Phosphor Icons + 现有面板 CSS + `tr()` i18n

## 实现方案

### 1. config.yaml → database → UI 链路修复（根因修复）

- **根因**：`loadConfig`（`backend/src/config.ts:228-256`）仅对 `connections` 与 `providers` 调用 `expandEnvReferences`；`router`/`watchdog`/`worker` 节中的 `${DEFAULT_PROVIDER}`/`${DEFAULT_MODEL}` 保持字面量，`modelSeedFromConfig().selection()`（`config.ts:183-194`）匹配不到已展开的 provider → 三个角色 seed 为 `undefined` → DB routing 为 null → UI 回显为空。
- **修复**：在 `loadConfig` 中对 `rawConfig.router`、`rawConfig.watchdog`、`rawConfig.worker` 同样调用 `expandEnvReferences`（与 providers 行为一致：env 未设置且无 `:-fallback` 时抛出明确错误）。
- **性能**：启动时一次性字符串替换，O(配置大小)，无运行时开销；`seedModels`（`store.ts:383-409`）已保证幂等且不覆盖控制台值。

### 2. Worker 健康检查（后端）

- 在 `backend/src/api/self-check.ts` 新增 `workerDefinitionChecks(app)`：
- `app.enabledDefinitions()` 获取启用定义（复用现有 allowlist 过滤）；
- 每个定义：`app.settings.resolve("worker", def.model)` 解析 profile 路由（缺失时回退默认 worker 路由，失败报 warning/error）；
- 通过 `app.store.tasks.listOpen()` 按 `task.definition.id` 归属统计各定义活跃任务（`Task.definition` 为 `WorkerDefinitionSpec`，已确认含 id），全程只读；
- 产出 `SelfCheckItem`：id=`worker:<defId>`、label=`Worker · <defId>`，沿用 `measure()` 超时/计时、`mapLimited()` 限流（10s / 并发 3）与 `redacted()` 错误脱敏；
- 接入 `runSelfCheck` 并行数组（置于 `workerCheck` 之后）；前端 `checks` 列表为通用渲染，无需新增 i18n。

### 3. UI 重构（前端）

- `ModelSettings.tsx`：删除 `RoutingEditor`、`ModelPicker` 及 `Props.profiles`（仅 RoutingEditor 使用），裁剪 `ModelRouting`/`ModelSelection` 相关引用，仅保留 Provider 管理。
- `SelfCheckPanel.tsx`：`RoutingEditor` + `ModelPicker` 移入本文件（补充 `CpuIcon`/`FloppyDiskIcon`、`ModelRouting`/`ModelSelection`/`RuntimeSettings` 导入）；组件新增 props，路由区渲染在自检结果区之后，`onSaved` 同步更新 settings。
- `SystemPage.tsx`：删除 selfCheck tab 按钮；`SelfCheckPanel` 在 `PageHeading` 之后常驻渲染（`settings` 加载完成后传入）；加载守卫调整为 settings 未就绪时统一显示 loading；`ModelSettings` 不再传 `profiles`。
- `locales/zh.ts`、`en.ts`：移除 `system.tabSelfCheck` 键。

## 架构设计

```mermaid
flowchart LR
    A[config.yaml<br/>router/watchdog/worker + ENV] --> B[loadConfig<br/>expandEnvReferences]
    B --> C[modelSeedFromConfig]
    C --> D[seedModels / seedDefinitionModels<br/>幂等 seed 不覆盖控制台]
    D --> E[(Settings DB row: runtime)]
    E --> F["GET /api/settings"]
    F --> G[SystemPage]
    G --> H[SelfCheckPanel<br/>RoutingEditor 保存 PUT /api/settings/routing]
    G --> I[ModelSettings 仅 Provider]
    E --> J[resolve(worker, profile)]
    J --> K["POST /api/system/self-check<br/>+ workerDefinitionChecks"]
    K --> H
```

## 目录结构

```
backend/src/
├── config.ts               # [MODIFY] loadConfig 对 router/watchdog/worker 节展开 ${ENV} 引用
└── api/self-check.ts       # [MODIFY] 新增 workerDefinitionChecks 并接入 runSelfCheck
frontend/src/
├── components/
│   ├── ModelSettings.tsx   # [MODIFY] 移除 RoutingEditor/ModelPicker 与 profiles prop
│   └── SelfCheckPanel.tsx  # [MODIFY] 移入 RoutingEditor/ModelPicker，新增 props
├── pages/SystemPage.tsx    # [MODIFY] 移除自检 tab，常驻渲染 SelfCheckPanel，调整加载守卫
└── locales/{zh,en}.ts      # [MODIFY] 移除 system.tabSelfCheck 键
```

## 关键代码结构

```ts
// SelfCheckPanel.tsx 新组件契约（RoutingEditor 随迁，签名不变）
type Props = {
  settings: RuntimeSettings;
  profiles: string[];
  onSaved: (settings: RuntimeSettings) => void;
};
export function SelfCheckPanel({ settings, profiles, onSaved }: Props): JSX.Element;
```

Worker 健康检查复用现有 `SelfCheckItem` 类型，无需新增接口。