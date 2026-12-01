---
name: config-connections-init
overview: 为 config.yaml 新增 connections 配置段，用于初始化 feishu/github/webhook 三个入站通道到 SettingsStore（runtime.json），仅填充缺失配置不覆盖控制台已有设置，密钥支持 ${ENV_VAR} 环境变量引用。
todos:
  - id: config-schema-env
    content: 在 config.ts 复用 AdaptersSchema 增加 connections 段，并在解析前展开 ${ENV_VAR}
    status: completed
  - id: store-seed
    content: 在 store.ts 抽取校验函数并新增 seedConnections 幂等播种方法
    status: completed
  - id: wire-app
    content: 在 App 构造器接入 seedConnections，保证启动即生效
    status: completed
    dependencies:
      - config-schema-env
      - store-seed
  - id: config-docs
    content: 更新 config.yaml 与 config.example.yaml 的 connections 注释示例
    status: completed
    dependencies:
      - config-schema-env
  - id: tests
    content: 补充配置解析、环境变量、幂等播种与不覆盖已有配置的测试
    status: completed
    dependencies:
      - config-schema-env
      - store-seed
      - wire-app
---

## 产品概述

为 `backend/config.yaml` 新增 `connections` 配置段，使 feishu / github / webhook 三个入站通道可在配置文件中声明并在启动时自动初始化到运行时设置中，减少必须依赖 Web 控制台逐项配置的步骤。

## 核心功能

- 在 `config.yaml` 中通过 `connections` 段声明 feishu / github / webhook 三个入站通道的开关与连接参数；字段命名沿用现有 adapter 配置（camelCase）。
- 密钥类字段支持 `${ENV_VAR}` 环境变量引用，避免在配置文件中写入明文；引用缺失时以明确错误失败，而非静默留空。
- 启动时仅初始化「尚未配置」的通道：运行时设置文件不存在或对应 adapter 仍为默认空值时写入，已通过控制台配置过的通道保持不变。
- 初始化经现有校验与原子写入链路落盘，保持 `0600` 权限；仅在实际发生写入时递增 revision，重复启动幂等。
- 配置生效后，前端 Connections 页面与入站分发照常展示/启用对应通道，飞书 WebSocket 在启动时自动建立连接。
- 在 `config.yaml` 与 `config.example.yaml` 中提供注释示例，说明环境变量用法、密钥安全要求及 `enabled: true` 才会激活通道。

## 技术栈

沿用项目现有技术栈：TypeScript + Node.js、zod（配置与设置校验）、`yaml`（配置解析）、`node:test` + `tsx`（测试命令 `tsx --test test/**/*.test.ts`，见 `backend/package.json` L15）。不引入新依赖或新框架。

## 实现方式

策略：在配置加载阶段解析并展开 `connections` 中的环境变量引用，在 `App` 构造阶段将配置种子化写入 `SettingsStore`，后续完全复用现有的 adapter 校验、原子写入、Ingress 开关与飞书重连链路。

关键技术决策：

- **复用 `AdaptersSchema` 而非重复定义**：`backend/src/settings/store.ts` L87-92 已导出 `AdaptersSchema`，且该文件不依赖 `config.ts`（仅依赖 node 内置模块、zod、`llm/types`），因此 `config.ts` 直接 import 不会形成循环依赖，也避免 schema 漂移。
- **环境变量在 Zod 解析前展开**：`httpUrl` 等字段带 `.transform`/校验，若先解析会把 `${VAR}` 判为非法 URL；因此在 `ConfigSchema.parse()` 之前对 `raw.connections` 递归替换 `${NAME}`，缺失变量立即抛出含变量名与配置路径的错误。
- **仅初始化缺失项**：以「与 `AdaptersSchema.parse({})` 的默认值深度相等」判定 adapter 未被配置；逐 adapter 判断，避免一个通道已配置就跳过全部。写入前复用与 `saveAdapter` 相同的合法性校验，非法配置照常报错。
- **播种点选在 `App` 构造器**（`backend/src/app.ts` L96-117）而非仅 `cmdInit`：`serve` 每次启动都会经过构造器，且种子化幂等安全；放在 `new Adapters(...)` 与 `new Ingress(...)` 之前，保证后续组件读到的是已初始化设置，`App.start()` 中的 `feishuConnection.reconcile()` 自然生效。`cmdInit` 无需改动。
- **抽取校验函数**：将 `saveAdapter` L237-265 的 enabled 校验提取为 `assertAdaptersValid(adapters)`，供 `saveAdapter` 与新增的种子方法共用，遵循 DRY 且不改变现有行为。
- **不改动控制台 API 与前端**： Connections 页面从 `console-view.ts` 读取 settings 快照，配置写入后自动反映，无需前端变更。

性能与可靠性：配置解析仅在启动时一次执行，O(配置字段数)，无热路径开销；种子化只在确实写入时调用一次 `commit()`（fsync + rename，原子且 0600），重启不产生多余磁盘写入或 revision 膨胀。

## 实施注意事项

- 直接修改 `SettingsStore.state` 会绕过校验与 `commit()`；新增种子方法必须走 `commit()`，并复用 `assertAdaptersValid`。
- 环境变量替换仅作用于 `connections` 段，避免影响现有 `instance`/`console` 等段的语义；替换仅做单遍，不对 env 值本身递归展开。
- `connections` 用 `.optional()`：未声明该段时完全跳过播种，保持旧配置零行为变化。
- `sources:` 段不参与通道激活：`app.ts` L113-117 对 github/feishu/webhook 只看 `settings.adapters[source].enabled`，文档需明确说明。
- 不记录或输出任何密钥明文；如需可观测性，仅在 App 构造器中通过既有 `events.emit` 发出「已初始化通道名称」的系统事件（不含凭据）。
- 保持向后兼容：无 `connections` 段、runtime.json 已存在、或控制台已配置过的场景行为不变。

## 架构设计

```mermaid
flowchart LR
  A[config.yaml connections] --> B[loadConfig: 展开 ${ENV_VAR}]
  B --> C[App 构造器]
  C --> D[SettingsStore.seedConnections]
  D --> E[runtime.json 0600 原子写入]
  E --> F[Adapters / Ingress / console-view]
  E --> G[App.start: feishuConnection.reconcile]
```

## 目录结构

```
d:/my_git/opensuperagent/
├── backend/
│   ├── src/
│   │   ├── config.ts                    # [MODIFY] 引入 AdaptersSchema；ConfigSchema 增加可选 connections 段；新增 `${ENV_VAR}` 递归解析辅助函数，在 parse 前对 raw.connections 展开，缺失变量抛出明确错误。
│   │   ├── settings/
│   │   │   └── store.ts                 # [MODIFY] 抽取 assertAdaptersValid(adapters)；新增 seedConnections(input): boolean，逐 adapter 判定是否为默认空值并仅填充缺失项，复用校验与 commit()，返回是否发生写入。
│   │   ├── app.ts                       # [MODIFY] 构造器内在创建 SettingsStore 之后、创建 Adapters/Ingress 之前，若 config.connections 存在则调用 seedConnections；可选发出不含密钥的系统事件。
│   │   ├── config.yaml                  # [MODIFY] 增加注释形式的 connections 示例（feishu/github/webhook），说明 ${ENV_VAR}、enabled 语义与禁止明文密钥。
│   │   └── config.example.yaml          # [MODIFY] 同步增加相同的 connections 注释示例与说明。
│   └── test/
│       ├── config.test.ts               # [MODIFY] 新增 connections 段解析、环境变量展开成功、缺失环境变量报错的用例（使用 node:test + node:assert/strict 现有风格）。
│       └── settings.test.ts             # [MODIFY] 新增 seedConnections 用例：填充空 adapter、不覆盖已有配置、重复调用幂等/revision 不变、非法 enabled 配置抛错。
```

## 关键代码结构

新增的内部契约（仅签名，不含实现）：

```ts
// config.ts
// ConfigSchema 增加：connections: AdaptersSchema.optional()
// AppConfig 由 z.infer 自动包含 connections?: AdaptersConfig

// settings/store.ts（SettingsStore 类内）
seedConnections(input: unknown): boolean;
private assertAdaptersValid(adapters: AdaptersConfig): void;
```

字段形态复用现有 `AdaptersConfig`：`connections.feishu`（enabled / receiveMode / apiBaseUrl / appId / appSecret / verificationToken / encryptKey / chats / actors / botOpenId）、`connections.github`（enabled / apiBaseUrl / token / webhookSecret / repos / actors / botLogin / mention）、`connections.webhook`（enabled / secret / callbackUrl / outboundSecret / actors）。