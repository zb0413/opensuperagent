---
name: requirements-worker-and-handoff
overview: 新增需求分析 Worker 产出需求文档；用户确认后，将需求交接给 coding Worker，由其先拆解开发任务再逐项实现。
todos:
  - id: verify-targets
    content: 使用 [subagent:code-explorer] 复核定义、API、前端与测试插入点
    status: completed
  - id: add-requirements-worker
    content: 新增需求分析 Worker、skill 与白名单配置
    status: completed
    dependencies:
      - verify-targets
  - id: implement-handoff-api
    content: 实现确认后交接 API、artifact 契约与任务传递
    status: completed
    dependencies:
      - add-requirements-worker
  - id: update-coding-breakdown
    content: 使用 [skill:skill-creator] 增强 coding 的任务拆解流程
    status: completed
    dependencies:
      - add-requirements-worker
  - id: update-frontend-ui
    content: 展示需求文档、确认按钮、交接状态与流程图
    status: completed
    dependencies:
      - implement-handoff-api
  - id: update-tests-i18n
    content: 更新测试、翻译与种子数量断言
    status: completed
    dependencies:
      - implement-handoff-api
      - update-coding-breakdown
      - update-frontend-ui
  - id: run-verification
    content: 运行后端与前端相关测试并修复回归
    status: completed
    dependencies:
      - update-tests-i18n
---

## 用户要求

增加一个需求分析 Worker，负责从用户对话与现有产物中挖掘真实需求，整理成结构化需求文档。需求文档完成后不自动进入开发，而是先展示给用户；用户确认后，再将需求交接给已有的 `coding` Worker，由 `coding` 先输出开发任务拆解清单，再按清单逐项实现。

## 产品概述

系统在原有 Router 自动分派 Worker 的基础上，新增一条“需求分析 → 用户确认 → 开发任务拆解与实现”的清晰链路。用户提交模糊或复杂需求后，可由需求分析 Worker 产出可审阅的需求文档；确认动作把文档作为交接内容传给 coding Worker，避免未经确认直接进入代码实现。

## 核心功能

- 新增需求分析 Worker：基于对话、上下文和已有任务产物提炼目标、范围、约束、验收标准、假设与遗留问题。
- 生成结构化需求文档：产出 implementation-ready 的需求文档，并标记可交付给 coding 的状态。
- 用户确认交接：需求完成后展示文档与交接提议，用户确认后才创建 coding Task。
- 需求到开发的交接：把需求文档内容或稳定引用传递给 coding Worker，避免工作区隔离导致的信息丢失。
- 开发任务拆解与实现：coding Worker 接手后先生成开发任务清单，再逐项实现并反馈结果。
- 可见性更新：Worker 列表、任务详情、路由/流程图和翻译文案能展示新 Worker 与交接关系。

## 技术栈与约束

沿用现有项目技术栈与架构，不引入新框架：

- 后端：TypeScript / Node.js，现有 Prisma-like store、Catalog、Router、WorkerLoop、Task、Delivery 体系。
- Worker：数据驱动定义，`WorkerDefinitionSpec` YAML 定义 + `works` 白名单启用，由统一 `WorkerLoop` 执行。
- 前端：React + TypeScript，按 `definitions` 自动渲染 Worker 卡片、任务详情和流程图。
- 配置：`backend/config.yaml` 与 `backend/config.example.yaml` 的 `works` 列表控制 Worker 可见性与可执行性。
- 测试：现有 Vitest/Jest 风格测试目录 `backend/test/`。

关键事实：

- Worker 不是 TS 子类；新增 Worker 需要新增 YAML 定义并加入白名单。
- 当前没有 Worker→Worker handoff/workflow 引擎，且 worker 只能调用 `_read/_write/_edit/_skill` 与 `_submit_result`。
- `_submit_result` 结果只投递给原 trigger，不会自动创建下一个 Task。
- 每个 Task workspace 隔离，需求文档不能假设 coding Task 自动可见。

## 实现策略

采用“最小新增编排 + 显式交接 API + 复用现有 Task/Result/State 机制”的方案：

1. **新增 requirements-analysis Worker 定义**

- 在 `backend/seed/definitions/requirements-analysis.yaml` 新增 Worker。
- 复用 `requirements-clarification` skill，并新增或增强“需求文档化”指引，要求输出结构化 markdown 文档和可供 coding 接手的交接摘要。
- 使用现有工具 `_read/_skill`（必要时 `_write` 用于写 `requirements.md`），`allowShell: false`，保持只读/低风险。
- 加入 `works` 白名单，使 Router prompt、API、控制台和 WorkerLoop 可见可执行。

2. **扩展结果协议，表达“可交接需求文档”**

- 复用现有 `_submit_result` 的 `{ outcome, notice, summary, artifacts? }` 结构，不新增 Worker 工具。
- 约定 `requirements-analysis` 的 completed 结果中 `artifacts` 包含一个需求文档 artifact：
    - `type: "requirements-document"`
    - `title`
    - `content` 或 `path`
    - `checksum`（若有文件内容/path 时可选，用于确认时校验）
- 前端和 API 从 Task result 中识别该 artifact，展示“交接给 coding”按钮。
- 这样不破坏现有结果结构，也不影响其他 Worker。

3. **新增“确认后交接”后端入口**

- 新增 `POST /api/tasks/:taskId/handoff` 或在现有 tasks API 中新增等价端点。
- 入参包含：`targetDefinition: "coding"`、可选 `artifactIndex`、可选用户编辑后的 `objective`。
- 服务端校验：
    - 源任务存在且 definition.id 为 `requirements-analysis`。
    - 源任务 status 为 `completed`。
    - result.artifacts 中存在合法 requirements document。
    - `coding`  definition 存在、active 且在白名单内。
    - 防重复交接：幂等键或记录 handoff 关系，避免重复点击创建多个 coding Task。
- 服务端构造新 Task：
    - `definition`: 当前 coding 定义快照。
    - `objective`: "根据以下已确认需求文档，先拆解开发任务清单，再逐项实现……" + 文档正文。
    - `triggerIds`: 复用源任务触发链，确保结果投递回原会话/频道。
    - 将 handoff 关系写入 task metadata 或 trigger payload，供前端展示。
- 文档传递优先使用 artifact.content 内联进 objective；若文档过大，则复制到目标 Task workspace，并在 objective 给出绝对路径。因为 Task workspace 隔离，不能只传相对路径。

4. **前端展示与确认**

- 在任务详情页识别 requirements-analysis 的 completed 结果 artifact。
- 展示需求文档正文、验收标准、遗留问题和“确认并交接给 coding”按钮。
- 点击后调用 handoff API；成功后跳转到新 coding Task 或刷新任务列表。
- 流程图增加 requirements-analysis → coding 的确认后边，文案标注“用户确认”。
- Worker 卡片会自动出现，但需补翻译表和 UI 文案。

5. **coding Worker 支持“先拆分再实现”**

- 新增 skill：`development-task-breakdown`，指导 coding 在收到需求文档时：

    1. 先输出有序开发任务清单；
    2. 每项包含目标、涉及文件/模块、验收标准、依赖、风险；
    3. 再按清单逐项实现；
    4. 每完成一组任务用 notice/summary 汇报进展；
    5. 最终 `_submit_result` 时附任务清单与完成状态。

- 更新 `coding.yaml` 引用该 skill，并调整 systemPrompt 明确“若 objective 包含已确认需求文档，先拆解再实现”。
- 不直接改代码生成开发任务实体，因为系统里的 Task 已是开发任务容器；coding 输出的清单作为 result/artifact 呈现。

6. **测试与兼容性**

- 更新 definitions/skills 数量断言与种子导入测试。
- 增加 handoff API 测试：成功、重复交接、非法源任务、缺 artifact、coding 禁用、文档过大路径传递。
- 更新 flow 测试覆盖 console/web 入口最终形成 requirements Task → 用户确认 → coding Task。
- 更新 i18n key 对齐和翻译表。
- 保持现有 Router 分派行为不变；新 Worker 只是被 Router 可发现，不强制所有请求走需求流程。

## 性能与可靠性

- pump 每 400ms 调度，不应在 WorkerLoop 内做同步大文件复制或阻塞 I/O；handoff API 中执行一次文档内联/复制即可。
- 需求文档体积设上限；超过阈值时写入目标 Task workspace，仅传路径与摘要，避免 objective 过大增加模型上下文压力。
- handoff 必须用幂等键或显式 handoff 记录，避免用户重复点击创建多个开发任务。
- 所有错误返回可操作信息：源任务状态不正确、需求文档缺失、coding 未启用等。
- 不在日志中打印完整需求文档或用户敏感内容，只记录 taskId、definitionId、artifact 类型和大小。

## 架构设计

```mermaid
flowchart LR
    U[用户提交需求] --> R[Router]
    R -->|分派| W[requirements-analysis Worker]
    W -->|生成需求文档 artifact| T[requirements Task completed]
    T --> UI[前端展示需求文档与交接按钮]
    UI -->|用户确认| H[handoff API]
    H -->|创建 Task 并传递文档| C[coding Worker]
    C -->|先输出开发任务清单| P[开发任务拆解 artifact]
    C -->|逐项实现| D[代码变更与测试结果]
```

## 目录结构

```text
d:/my_git/opensuperagent/
├── backend/
│   ├── seed/
│   │   ├── definitions/
│   │   │   ├── requirements-analysis.yaml  # [NEW] 需求分析 Worker 定义。配置 id、description、中文 systemPrompt、model/provider、agent_type、tools、skills 与 cli.allowShell；要求产出结构化需求文档 artifact，并在完成后提交结果。
│   │   │   └── coding.yaml                 # [MODIFY] coding Worker 定义。调整 systemPrompt：收到已确认需求文档时先输出开发任务拆解清单再逐项实现；新增 development-task-breakdown skill 引用。
│   │   └── skills/
│   │       ├── requirements-clarification/
│   │       │   └── SKILL.md                # [MODIFY] 增强需求澄清输出格式，补充需求文档结构与 handoff artifact 约定；保留现有澄清语义，不改变 triage 行为。
│   │       └── development-task-breakdown/
│   │           └── SKILL.md                # [NEW] 开发任务拆解 skill。定义从需求文档提取任务、列出目标/范围/验收/依赖/风险、按优先级实现和汇报结果的流程。
│   ├── config.yaml                         # [MODIFY] works 列表加入 requirements-analysis，确保本地默认启用。
│   ├── config.example.yaml                 # [MODIFY] works 列表加入 requirements-analysis，作为示例与测试依据。
│   ├── src/
│   │   ├── types.ts                        # [MODIFY] 为 Task result artifacts 或 task metadata 增加 handoff 相关类型；定义需求文档 artifact 契约与 handoff 记录类型。保持向后兼容。
│   │   ├── api/
│   │   │   └── server.ts                   # [MODIFY] 新增 handoff 端点；校验源任务、 artifact、目标 Worker 白名单、幂等性；创建 coding Task 并投递结果。
│   │   ├── tasks/
│   │   │   └── create.ts                   # [MODIFY] 支持从 handoff 创建 Task 时写入 metadata/handoff 关系，并支持将大文档复制到目标 workspace。
│   │   ├── worker/
│   │   │   ├── commands.ts                 # [MODIFY] 如需要，扩展 submit result 输入类型以描述合法 artifact.type；保持现有字段兼容。
│   │   │   └── controls.ts                 # [MODIFY] 对 requirements-analysis 的 completed result 做 artifact 规范化校验；必要时记录 handoff-ready 状态。
│   │   └── router/
│   │       └── prompts.ts                  # [MODIFY] 在 Router 分派说明中新增 requirements-analysis 的适用场景：复杂需求挖掘与文档化、确认后转 coding。
│   └── test/
│       ├── catalog.test.ts                 # [MODIFY] 更新 definitions/skills 数量断言，校验新 Worker 和 skill 的字段及引用。
│       ├── yaml-seed.test.ts               # [MODIFY] 验证 requirements-analysis 定义与 development-task-breakdown skill 可被正确导入。
│       ├── worker-allowlist.test.ts         # [MODIFY] 验证 requirements-analysis 加入 works 后在 Router prompt、API、控制台可见可执行。
│       ├── worker-result.test.ts            # [MODIFY] 验证 requirements-analysis result artifact 规范化与 handoff-ready 识别。
│       ├── flow.test.ts                    # [MODIFY] 增加 requirements-analysis → 用户确认 → coding Task 的端到端流程测试。
│       ├── tasks-api.test.ts               # [MODIFY] 覆盖 handoff 端点成功与失败场景。
│       └── i18n.test.ts                    # [MODIFY] 若新增 UI 文案 key，更新测试期望。
├── frontend/
│   ├── src/
│   │   ├── api.ts                          # [MODIFY] 新增 WorkerDefinition 字段类型适配与 handoff API 调用方法。
│   │   ├── App.tsx                         # [MODIFY] 在任务详情/Workers 页面展示新 Worker 信息与交接入口；调用 handoff API 并处理成功跳转。
│   │   ├── components/
│   │   │   ├── Details.tsx                 # [MODIFY] 渲染需求文档 artifact、确认按钮和交接状态。
│   │   │   ├── FlowCanvas.tsx              # [MODIFY] 增加 requirements-analysis → coding 的确认后交接边。
│   │   │   └── RouterTrace.tsx             # [MODIFY] 展示交接链路与 coding 任务来源。
│   │   ├── pages/
│   │   │   └── TasksPage.tsx               # [MODIFY] 支持按 requirements-analysis/coding 过滤并展示 handoff 关联任务。
│   │   └── locales/
│   │       ├── en-data.ts                  # [MODIFY] 补充 requirements-analysis 中文 description 的英文翻译。
│   │       ├── en.ts                       # [MODIFY] 补充交接按钮、文档标题、状态等英文文案。
│   │       └── zh.ts                       # [MODIFY] 补充对应中文 UI 文案。
```

## 关键契约

需求文档 artifact 建议契约：

```ts
type RequirementsDocumentArtifact = {
  type: "requirements-document";
  title: string;
  summary?: string;
  content?: string;
  path?: string;
  version?: number;
};
```

handoff 记录建议契约：

```ts
type HandoffRecord = {
  sourceTaskId: string;
  targetTaskId: string;
  fromDefinitionId: "requirements-analysis";
  toDefinitionId: "coding";
  artifactIndex: number;
  createdAt: string;
  idempotencyKey: string;
};
```

## Agent Extensions

### SubAgent

- **code-explorer**
- Purpose: 在实施前按需复核 Worker 定义、handoff API、前端详情与测试文件的精确插入点，避免改动遗漏。
- Expected outcome: 输出每个待修改文件的精确路径、现有模式、调用链和最小改动建议，供实现阶段直接落地。

### Skill

- **skill-creator**
- Purpose: 规范创建 `development-task-breakdown` skill，并指导增强 `requirements-clarification` skill 的结构与触发说明。
- Expected outcome: 产出符合项目 SKILL.md frontmatter 约定、内容清晰可执行的 skill 文档。