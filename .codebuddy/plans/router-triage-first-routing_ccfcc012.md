---
name: router-triage-first-routing
overview: 让 Router 在存在分诊 Worker 时确定性地把所有非 handoff 输入先转发给 `triage`，在没有启用分诊 Worker 时回退到现有「读取 works 的 id/description、由 Router LLM 分发」的逻辑，并补充配置与测试。
todos:
  - id: implement-triage-first
    content: 在 loop.ts 实现分诊优先转发并接入 tick
    status: completed
  - id: fix-works-config
    content: 修正两处配置中的 triagel 为 triage 并补充说明
    status: completed
  - id: isolate-test-fixture
    content: 调整测试夹具默认关闭 triage 保持稳定
    status: completed
    dependencies:
      - fix-works-config
  - id: add-triage-tests
    content: 新增 router-triage 测试覆盖优先与回退
    status: completed
    dependencies:
      - implement-triage-first
      - isolate-test-fixture
  - id: validate-changes
    content: 运行 typecheck 与测试验证改动
    status: completed
    dependencies:
      - add-triage-tests
      - fix-works-config
---

## 用户要求

- `router` 收到输入时，优先转发给分诊 Worker（`triage`）。
- 若没有启用分诊 Worker，则由 `router` 读取 `works` 中 Worker 的 `id` 与 `description`，自行判断并分发。
- 保留已有 handoff 链路、任务幂等与线程复用行为。

## 产品概述

输入进入 `router` 后，系统先尝试交给分诊 Worker 做意图识别与改派；只有分诊不可用时，才回退到 Router 依据可用 Worker 描述进行分发。用户可通过 `works` 配置决定是否启用分诊优先模式。

## 核心功能

- 分诊优先：启用 `triage` 时，新输入直接创建或复用分诊任务。
- 无分诊回退：未启用 `triage` 时，保持现有 Router 分发逻辑不变。
- handoff 豁免：显式 worker-to-worker handoff 仍按原目标 Worker 处理，不进入分诊。
- 可观测与可重试：转发写入事件日志，失败输入保留在 router inbox 等待重试。

## 技术栈

- 现有后端：TypeScript、Node.js 22+、ESM，模块位于 `backend/src/router`、`backend/src/storage`、`backend/src/worker`。
- 测试：`node:test` 经 `tsx` 运行；验证脚本为 `npm run typecheck` 与 `npm test`。

## 实现方案

- 在 `RouterLoop.tick()` 中维持现有顺序：先执行 `dispatchAutomaticHandoffs()`，再新增 `forwardToTriage()`；仅当分诊转发后仍有剩余输入，或分诊不可用时，才打开 router 会话并进入原 LLM 分发路径。
- 分诊优先采用确定性转发而非提示词约束：省去一次 Router LLM 调用，避免模型忽略指令；复用 `RouterTools.startTask()` 的 `toolCallId` 幂等、trigger 去重、同线程任务复用能力。
- 分诊判定基于一次 `filterEnabledDefinitions(this.isWorkerEnabled, await this.store.catalog.listActiveDefinitions())` 结果，查找 `id === "triage"`；未找到则直接返回 0，自然回退到原路径。
- 输入按 `threadId` 分组：同一线程的多条输入合并到一次 `startTask()`，无线程的输入各自一组；objective 取首个 trigger payload 的 `text`，否则取 `trigger.preview`。
- handoff 输入跳过分诊：`source=handoff` 的输入已有明确目标 Worker，继续由原逻辑处理，避免破坏 `sourceTaskId`、`parentTaskId`、`traceId` 链路。

## 性能与可靠性

- 每轮 `tick()` 只在原有 catalog 查询基础上复用同一份定义列表，不新增数据库查询类型；时间为 O(n + g)，n 为待处理输入数，g 为线程分组数。
- 分诊优先路径不调用 LLM，降低延迟与成本；回退路径保持原提示词与批次格式。
- 失败时发出错误事件且不 `markDone`，下一轮由相同 `toolCallId` 幂等重试，避免重复建任务。

## 实现注意事项

- 不改动 `RouterTools`、`router/prompts.ts`、`app.ts` 主流程，避免影响 Router trace、Console 与现有测试。
- 事件使用 `EventBus.emit({ scope: "router", kind: "router.triage_forwarded", ... })`，payload 仅含 `triggerId`、`taskId`、`created`、`definition`；错误摘要只含错误消息与 `triggerId`，避免日志膨胀或泄露正文。
- `config.yaml` 与 `config.example.yaml` 中的 `triagel` 是不存在的定义 id，应修正为 `triage`；由于测试夹具使用 `config.example.yaml`，需在 `temporaryApp()` 中默认过滤掉 `triage`，让旧测试保持回退路径，新测试显式启用。

## 架构设计

- 输入流：`inbox(router)` → `RouterLoop.tick()` → `dispatchAutomaticHandoffs()` → `forwardToTriage()` → 若仍有输入 → Router LLM 分发。
- 组件关系：`RouterLoop` 负责决策顺序，`RouterTools.startTask()` 负责落库与幂等，`EventBus` 负责审计，`config.works` 负责开关。

## 目录结构

```text
backend/
├── src/router/
│   └── loop.ts                  # [MODIFY] 新增分诊定义常量与 forwardToTriage 私有方法；在 tick 中接入分诊优先转发，合并重新读取 inbox 与返回计数逻辑；跳过 handoff；失败不 markDone 并记录事件。
├── config.yaml                  # [MODIFY] 将 works 中的 triagel 修正为 triage，并补充说明：启用 triage 时 router 优先转发，移除后回退到 id/description 分发。
├── config.example.yaml          # [MODIFY] 同样修正 triagel 为 triage 并补充注释，作为用户复制配置的默认说明。
├── test/helpers/harness.ts      # [MODIFY] 在 temporaryApp 的 configure 调用前默认从 config.works 移除 triage，保证既有夹具测试仍走原 Router 分发；新测试可显式加回。
└── test/router-triage.test.ts   # [NEW] 覆盖分诊启用时创建 triage 任务且不启动 router run、未启用时回退到 fixture 的 coding 分发、handoff 不被分诊拦截、重复 tick 幂等。
```

## 关键代码结构

```ts
// backend/src/router/loop.ts
const TRIAGE_DEFINITION_ID = "triage";

private forwardToTriage(items: InboxItem[]): Promise<number>;
```

## 验证

- `npm run typecheck`
- `npm test`，重点观察 `router-triage`、`worker-allowlist`、`handoff-service`、`tasks-api`、`model-routing` 等测试。