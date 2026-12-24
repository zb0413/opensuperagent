---
name: compress-plan-writing-and-malformed-sse-retry
overview: 压缩 plan worker 撰写 docs/development-tasks.md 的耗时（先骨架/依赖摘要再分块写入），并在 LLM 流式 SSE 解析出现异常时做单次模型请求幂等重试，避免整单失败与直接 handoff。
todos:
  - id: verify-call-paths
    content: 使用 [mcp:codegraph] 和 [subagent:code-explorer] 复核写入链路与 SSE 拦截点
    status: completed
  - id: shorten-plan-writing
    content: 改写 development-task-breakdown SKILL.md 与 plan.yaml，实现骨架先行和分块写入
    status: completed
    dependencies:
      - verify-call-paths
  - id: implement-sse-guard
    content: 新增 llm-sse-guard.ts，实现 SSE 规范化、分段校验与单次请求幂等重试
    status: completed
    dependencies:
      - verify-call-paths
  - id: wire-sessions
    content: 在 pizza-agent.ts 与 pi-agent.ts 注册 provider 并输出脱敏诊断
    status: completed
    dependencies:
      - implement-sse-guard
  - id: add-regression-tests
    content: 补充分块清单解析、malformed SSE 重试与无 handoff 回归测试
    status: completed
    dependencies:
      - shorten-plan-writing
      - wire-sessions
  - id: verify-and-document
    content: 运行 typecheck 与测试，更新 README 并核验 plan 定义生效
    status: completed
    dependencies:
      - add-regression-tests
---

## 用户要求

- 优先压缩耗时约 118.65s 的「撰写任务清单」步骤：将生成拆短，先输出任务骨架与依赖摘要，再分块写入 `docs/development-tasks.md`，避免一次性生成长文档。
- 修复 LLM 流式响应 malformed SSE 导致的整单失败：服务端保证 SSE JSON 规范，客户端对长响应分段校验；出现格式异常时幂等重试当前单次模型请求，而不是将失败直接转为 handoff。

## 澄清结果

- SSE 链路：模型提供方 SSE → 本机 Agent SDK（pi-ai / pizza / openai）解析，异常触发 AGENT_ERROR 与 run failed。
- 重试边界：仅在 SDK/流式解析层重放该次模型请求（有上限、幂等、不重放已提交的工具副作用），不改动 Task 状态机与 handoff 规则。

## 核心功能

- 两阶段清单产出：短骨架/依赖摘要先行，随后按任务项分块增量写入 `docs/development-tasks.md`，保持 `### T-xx` 标题、显式「依赖：T-xx」与复选框格式可被现有解析器和 triage 使用。
- SSE 规范化与分段校验：对本进程发出的模型流式请求做 SSE 帧规范化、逐帧 JSON 校验和终止符检查，避免长响应中单个坏帧升级为整单失败。
- 单次模型请求幂等重试：格式异常时以相同请求参数有限次重放，重试后结果正常回流 SDK；重试耗尽才沿用既有失败路径，并输出脱敏诊断事件。

## Tech Stack Selection

沿用现有工程栈，不引入新依赖：

- 后端：Node.js + TypeScript，Pizza / Pi 运行时（底层 `@earendil-works/pi-ai`、`openai` SDK），AgentOS VM CLI（`_read` / `_write` / `_edit` / `_skill`）。
- 配置：YAML worker 定义与 skill 文档；持久化沿用 Prisma；可观测性沿用 `EventBus` journal、`logger` 与 `getRedactor()`。
- 测试：Node 内置 test runner，复用 `backend/test/helpers/pizza.ts` 的 `pizzaHarness` 与 `streamReply`。

## Implementation Approach

采用「提示词与工具权限收紧 + 流式代理层防护」双轨方案。

1. **压缩任务清单撰写（最高优先级）**：改写 `development-task-breakdown/SKILL.md` 与 `plan.yaml` 的 systemPrompt，强制两阶段执行。阶段 A 仅在助手消息中输出极短的任务骨架/依赖摘要（T-xx 编号、标题、目标 worker、依赖边、关键路径），不复述验收标准；阶段 B 先用 `_write` 写入带唯一占位标记的骨架文件，再按每个 T-xx 或每 2 至 3 个小项用 `_edit --op search` 替换占位标记分块追加详情（目标、文件/模块、验收标准、依赖、风险），单块内容控制在约 1500 至 2500 字符内；最后以简短 `_submit_result` 提交并附 `docs/development-tasks.md`。在 `plan.yaml` 的 `tools` 中加入 `_edit`（`worker/definition.ts` 已允许该命令）。这样把一次长输出拆成多次短输出，减少单次模型等待时间与输出长度截断概率；额外工具调用开销为常数级，远低于一次百秒级长响应。

2. **修复 malformed SSE**：新增 `backend/src/session/llm-sse-guard.ts`，以幂等的一次性 `globalThis.fetch` 包装器实现进程内 LLM 流式代理层（pi-ai 在未传 `options.fetch` 时回退到 `globalThis.fetch`，pizza 与 pi 均经由该路径；无需改动 node_modules）。包装器仅拦截与当前已注册 provider `baseUrl` 匹配且 `Accept` 含 `text/event-stream` 的请求：

- 规范化侧（保证 SSE JSON 规范）：CRLF 归一、多行 `data:` 合并、忽略注释与心跳行、把合法数据重新序列化为规范 `event: ...\ndata: <JSON>\n\n` 帧，并检查终止符（Anthropic `message_stop` / OpenAI `[DONE]`）。
- 分段校验侧（客户端长响应校验）：在 `ReadableStream` 块边界增量解析 SSE 帧，对每个完整帧执行 `JSON.parse` 与单帧大小上限检查，不一次性缓冲整份长响应；仅对格式异常触发重放。
- 幂等重试：捕获坏帧、流提前结束或超大帧时，以完全相同的 URL、method、headers、body、signal 重放该次模型 HTTP 请求，最多重试 2 次（共 3 次），短退避并感知 abort；重试发生在工具执行之前，因此不会重放任何已提交工具副作用。仅重试耗尽才把错误交回 SDK 与既有 `failRun` 路径，不新增 handoff 通道。
- 诊断：通过 `logger.warn` 和任务作用域 `EventBus` `warning` 事件记录 `reason=malformed_sse_retry` / `malformed_sse_exhausted`、attempt、帧数与字节数，经 `getRedactor()` 脱敏，禁止输出原始 SSE 数据。

3. **性能与可靠性**：正常路径只做逐块增量解析，时间复杂度 O(响应字节数)、空间复杂度受单帧与响应上限约束，不额外增加模型请求；重试仅限格式异常，避免单帧损坏引发整单失败与人工重跑。

## Implementation Notes

- `plan.yaml` 修改属于团队定义源，运行中的定义来自数据库导入结果；修改后需重新导入或重启服务，并通过 `GET /api/definitions` 确认生效。
- 清单分块写入必须保留 `### T-xx` 标题、显式「依赖：T-xx, ...（无依赖写「依赖：无」）」与 `- [ ] T-xx`，以兼容 `backend/src/triage/development-tasks.ts` 的 `parseDevelopmentTasks` 与 `backend/src/triage/prompts.ts` 的关键路径判断。
- `_osa_edit` 的 `search` 操作要求 `old` 文本在文件中恰好匹配一次（`backend/src/execution/agentos/cli-commands.ts`），因此骨架占位标记必须唯一且逐块推进。
- `globalThis.fetch` 包装器必须幂等安装、支持卸载，并在测试中于 `finally` 清理，避免跨用例污染；按 provider baseUrl 与 `Accept` 双重白名单匹配，不影响 MCP、Console 或其它 HTTP 请求。
- 不修改 `TaskStatus` 状态机、数据库 schema、前端 UI，不新增事件 kind，保持 `worker-result` 与 `handoff` 幂等键语义不变。

## Architecture Design

```mermaid
flowchart LR
  P[plan worker] -->|阶段A 骨架与依赖摘要| S[短助手消息]
  P -->|阶段B _write 骨架 + _edit 分块| F[docs/development-tasks.md]
  F -->|parseDevelopmentTasks| T[triage 清单与关键路径]

  W[WorkerLoop] -->|handle.prompt| SF[SessionFacade Pizza/Pi]
  SF -->|streamSimple / globalThis.fetch| G[LLM SSE Guard]
  G -->|规范化 + 逐帧校验| OK[干净 SSE 帧回流 SDK]
  G -->|格式异常 最多重试2次| PROV[模型提供方]
  OK --> SF
  G -->|脱敏 warning 事件| E[EventBus journal]
```

## Directory Structure

```text
d:/my_git/opensuperagent/
├── backend/teams/developer/skills/development-task-breakdown/SKILL.md
│   # [MODIFY] 将清单产出改为两阶段：先输出短骨架/依赖摘要，再以 _write 写唯一占位骨架、
│   # 用 _edit --op search 逐块填充每项详情；限制单块长度与 _submit_result 摘要长度，
│   # 保留产物路径、依赖行与复选框格式要求。
├── backend/teams/developer/definitions/plan.yaml
│   # [MODIFY] systemPrompt 同步两阶段与分块写入要求，强调不在助手消息中复述全文；
│   # tools 中新增 _edit 以允许增量替换占位块。
├── backend/src/session/llm-sse-guard.ts
│   # [NEW] 进程内 LLM SSE 规范化与分段校验代理。提供 installLlmSseGuard / registerProviderBaseUrl /
│   # uninstall 等接口；拦截 provider baseUrl 且 Accept 含 text/event-stream 的 fetch；
│   # 增量解析 SSE 帧、逐帧 JSON.parse 与终止符校验、坏帧时有限次幂等重放同一模型请求、
│   # 输出脱敏 warning 诊断。
├── backend/src/session/pizza-agent.ts
│   # [MODIFY] 在 resolveModel / 会话创建路径注册当前 cfg.baseUrl 至 SSE guard，
│   # 并在 AGENT_ERROR 处理中避免输出原始 SSE 数据，保持既有 run 状态流转。
├── backend/src/session/pi-agent.ts
│   # [MODIFY] 与 pizza-agent 对称注册 provider baseUrl，确保 pi 运行时同样受益于
│   # SSE 规范化与单次请求重试。
├── backend/test/llm-sse-guard.test.ts
│   # [NEW] 单元测试：CRLF/多行 data 规范化、心跳过滤、长响应分块逐帧校验、
│   # 单帧坏 JSON 触发重试、重试上限与耗尽报错、abort 信号、非流式请求不拦截、
│   # baseUrl 白名单与脱敏诊断。
├── backend/test/pizza-runtime.test.ts
│   # [MODIFY] 基于 pizzaHarness 增加端到端回归：首次返回 malformed SSE、
│   # 重试返回正常流，断言同一 run 完成、无任务失败、无 triage handoff 通知、
│   # 已提交工具副作用不重放；并覆盖重试耗尽时既有失败路径。
├── backend/test/development-tasks.test.ts
│   # [MODIFY] 覆盖分块写入产出格式的解析：### T-xx 标题、复选框、依赖行与关键路径 ID 完整。
└── README.md
    # [MODIFY] 在上下文限制与占用治理段落补充简短说明：
    # 模型流式 SSE 帧在进程内规范化并逐帧校验，格式异常时幂等重试单次模型请求。
```

## Key Code Structures

```ts
export interface LlmSseGuardOptions {
  maxRetries?: number;          // 默认 2，即最多 3 次同一模型请求
  maxFrameChars?: number;       // 单帧上限，防止长响应坏帧拖垮内存
  maxBodyBytes?: number;        // 单次响应总上限
  backoffMs?: number[];         // 短退避序列
}
export function installLlmSseGuard(options?: LlmSseGuardOptions): () => void;
export function registerLlmProviderBaseUrl(baseUrl: string): void;
```

## Agent Extensions

### MCP

- **codegraph**
- Purpose: 在修改前核对 `_write` / `_edit` CLI 命令、`parseDevelopmentTasks`、`failRun` 与 `globalThis.fetch` 调用路径，确认改动边界。
- Expected outcome: 得到精确的符号与调用链清单，确认无遗漏调用点且不触碰状态机。

### SubAgent

- **code-explorer**
- Purpose: 复核测试布局、`pizzaHarness` 流响应式夹具与 worker 定义导入方式，确认回归测试落点。
- Expected outcome: 给出受影响文件、测试用例落点与执行顺序，验证不新增 API 或数据库迁移。