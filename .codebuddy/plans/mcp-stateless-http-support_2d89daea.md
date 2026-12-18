---
name: mcp-stateless-http-support
overview: 让后端 MCP 客户端兼容 2026-07-28 无状态 Streamable HTTP 协议（无 initialize 握手、请求携带 _meta 信封与 mcp-* 路由头），修复 doris-mcp 等新协议服务注册失败的问题，同时保留对旧版 stdio/SSE/2025 版 HTTP 服务的兼容。
todos:
  - id: stateless-client
    content: 使用 [mcp:codegraph] 核对 MCP 客户端相关符号后，新增 backend/src/mcp/stateless-http-client.ts 实现无状态 HTTP 客户端（信封、路由头、JSON/SSE 解析、-32022 协商、分页）
    status: completed
  - id: manager-integration
    content: 改造 backend/src/mcp/client-manager.ts 引入 McpToolClient 抽象并对 http 传输加入旧版失败后回退无状态客户端的逻辑，更新 backend/src/mcp/index.ts 导出
    status: completed
    dependencies:
      - stateless-client
  - id: tests
    content: 新增 backend/test/mcp-stateless.test.ts 用本地 http 假服务覆盖现代协议成功/错误/协商/SSE/回退流程，并跑通现有 backend/test/mcp.test.ts
    status: completed
    dependencies:
      - manager-integration
  - id: docs-verify
    content: 更新 backend/config.example.yaml MCP 注释说明现代无状态端点自动识别，执行 typecheck 与测试验证 doris-mcp 可正常注册
    status: completed
    dependencies:
      - manager-integration
---

## 产品概述

修复 MCP 服务注册失败问题：当用户配置了采用新版无状态 MCP 协议（2026-07-28）的远程 HTTP MCP 服务（如 `doris-mcp`）时，系统能正常连接、发现工具并调用；同时旧版 stdio、SSE 以及 2025 版 HTTP 服务仍按原有方式工作，配置无需改动。

## 核心功能

- 新版无状态协议连接：对 `type: http` 的 MCP 服务自动识别其采用的是新版无状态协议还是旧版握手协议，无需用户新增或修改配置字段
- 工具发现：完成新版协议下的工具列表获取与分页，正常解析工具名、描述与入参 Schema
- 工具调用：正确发起新版协议工具调用并返回文本/结构化结果，工具级失败正常抛出
- 协议协商：当服务返回不受支持的协议版本时，按服务声明的支持版本自动重试一次
- 兼容保留：stdio、SSE、旧版 HTTP 服务的行为与错误隔离保持不变；连接失败的报错信息仍可在控制台 MCP 服务列表中查看，且在各服务之间相互隔离

## 技术栈

- 继续使用现有后端 TypeScript（Node >= 22.19，原生 `fetch`/`Headers`）+ `@modelcontextprotocol/sdk@1.32.2`（仅用于 stdio/SSE/旧版 Streamable HTTP），无需引入新依赖
- 测试：沿用 `node:test` + `tsx`（`backend/package.json` 的 `test` 脚本）

## 实现方案

问题根因：目标服务 `http://192.168.14.151:3000/mcp` 实现的是 MCP 2026-07-28 无状态协议（无 `initialize` 握手，404-32601），每个 POST 必须携带 `mcp-protocol-version` / `mcp-method` / `mcp-name` 头部与 `params._meta` 信封键（`io.modelcontextprotocol/protocolVersion`、`clientInfo`、`clientCapabilities`）；而 SDK 1.32.2 最高仅支持 2025-11-25 且 `Client.connect()` 必然先发 `initialize`，因此注册必然失败。

关键决策：

1. **内建轻量无状态 HTTP 客户端**（新文件 `backend/src/mcp/stateless-http-client.ts`），直接基于 `fetch` 实现 `tools/list`、`tools/call`，不复用 SDK `Client`（无法跳过 initialize 且协议不兼容），也不去 patch SDK 内部行为。
2. **对无状态 HTTP 传输采用旧版优先、失败后自动探测的流程，不需修改配置 schema**：先按现有 SDK 流程尝试旧版连接；若失败，再尝试 2026-07-28 无状态握手/`tools/list`；若成功，就将其作为连接结果；若两种方式都失败，则保留旧版错误信息。这样用户现有 `config.yaml` 零改动即可生效，且对现有服务没有回归。
3. **协议协商**：默认使用 `2026-07-28`；若服务返回 `-32022 UnsupportedProtocolVersion` 且 `error.data.supported` 非空，则切换为其中受支持的版本并重试一次。
4. **最小客户端抽象**：将 `connection.client` 抽象为 `McpToolClient` 接口（`listTools` / `callTool` / `close`），SDK `Client` 与新的无状态客户端都兼容实现，管理器其余逻辑保持不变。
5. 性能：无状态客户端没有握手与 HTTP 会话开销，每次调用就是一次 POST；`tools/list` 仅在启动初始化时执行一次，分页逐页按需拉取；只在旧版连接失败的路径上才会多一次探测请求，对正常旧版服务没有额外延迟。
6. 可靠性：对所有 HTTP 响应，都必须同时依据状态码和 JSON-RPC 响应体进行判断；SSE 响应按 `data:` 事件解析并匹配请求 `id`；`resultType: "input_required"`（MRTR，客户端未声明 elicitation 能力）时抛出明确的不支持错误。

## 实现要点

- 请求头统一构建：先合并用户配置的 `headers`，再以大小写不敏感的方式设置 `content-type: application/json`、`accept: application/json, text/event-stream`、`mcp-protocol-version`、`mcp-method`；`tools/call`、`prompts/get` 追加 `mcp-name: params.name`，`resources/read` 追加 `mcp-name: params.uri`。
- `params._meta` 在保留原有键的基础上写入 `io.modelcontextprotocol/protocolVersion`、`io.modelcontextprotocol/clientInfo`（`name: "opensuperagent"`, `version: "0.1.1"`，与现有 SDK Client 一致）、`io.modelcontextprotocol/clientCapabilities`（`{}`）。
- 错误处理：响应体为 JSON-RPC error 时抛出错误，并包含 `code`、`message`（以及 `data.supported` 等信息）；HTTP 非 2xx 且无 JSON-RPC 正文时，抛出带状态码的 `Streamable HTTP error`；`tools/call` 返回 `isError: true` 的语义沿用 `client-manager.ts` 中 `resultText` + `if (result.isError)` 的现有处理。
- 响应解析：当 `content-type` 为 `text/event-stream` 时，逐事件解析 `data:` 行中的 JSON-RPC 消息，取匹配当前 `id` 的响应；当 `content-type` 为 `application/json` 时，直接解析。忽略无关通知或进度消息，`resultType` 为 `"complete"` 时直接取 `result`。
- 日志与安全：不输出请求头里的鉴权信息；错误信息通过现有的隔离逻辑，经由 `logger.warn('[mcp] server <name> unavailable: ...')` 记录并写入 `McpServerView.error`，不额外发起重试风暴，也不忽略异常。
- 影响面控制：不改 `McpTransportView` 与前端展示结构；不改 `schema.ts`；仅 `http` 传输启用无状态回退，`stdio`/`sse` 路径完全不变；`backend/config.yaml` 与 `config.example.yaml` 仅补注释说明支持现代无状态 HTTP 协议（自动识别）。

## 架构设计

改动集中在 MCP 客户端层，数据流为：
`app.ts` 创建 `McpClientManager` → `connectAll()` 并行对各 `http` 服务调用 `connect()` →
1) 旧版路径：SDK `Client` + `StreamableHTTPClientTransport` 的 `initialize` + `tools/list`
2) 失败后现代路径：`StatelessHttpMcpClient.listTools()`（POST /mcp，带信封与路由头；-32022 时按 `supported` 协商重试）
→ 统一以 `McpToolClient` 存入 `Connection`（含工具表与状态）→ `toolsFor()` 过滤白名单 → `callTool()` 由对应客户端执行并提取文本。

```mermaid
flowchart LR
  A[McpClientManager.connect http] --> B[旧版 SDK Client 连接]
  B -- 成功 --> E[Connection: SDK Client]
  B -- 失败 --> C[StatelessHttpMcpClient.listTools]
  C -- 成功 --> D[Connection: 无状态客户端]
  C -- 失败 --> F[Connection: failed + 旧版错误]
  D --> G[toolsFor / callTool]
  E --> G
```

## 目录结构

```
backend/
├── src/mcp/
│   ├── stateless-http-client.ts  # [NEW] MCP 2026-07-28 无状态 Streamable HTTP 客户端。实现
│   │                             #   MCP_STATELESS_PROTOCOL_VERSION 常量与 StatelessHttpMcpClient：
│   │                             #   fetch POST、头与 _meta 信封构建（protocolVersion/clientInfo/
│   │                             #   clientCapabilities、mcp-protocol-version/mcp-method/mcp-name）、
│   │                             #   JSON/SSE 响应解析、JSON-RPC 错误抛出、-32022 按 data.supported
│   │                             #   协商重试一次、tools/list（含 nextCursor 分页）、tools/call
│   │                             #   （resultType 校验，input_required 抛不支持错误）、close 空操作。
│   │                             #   可注入 fetch 以便测试。
│   ├── client-manager.ts         # [MODIFY] 定义最小 McpToolClient 接口（listTools/callTool/close），
│   │                             #   Connection.client 改用该接口；connect() 对 http 传输在旧版 SDK
│   │                             #   失败后回退尝试 StatelessHttpMcpClient（成功用其工具；现代表失败保留
│   │                             #   旧版错误）；close() 通过接口关闭；其余逻辑与日志格式保持不变。
│   └── index.ts                  # [MODIFY] 导出 StatelessHttpMcpClient 及协议版本常量供测试/外部使用。
├── test/
│   ├── mcp.test.ts               # [MODIFY/可选补充] 保持现有用例通过；如需要可添加现代回退的端到端用例。
│   └── mcp-stateless.test.ts     # [NEW] 用 node:http 起本地假服务覆盖：缺信封/头/版本不符返回
│                                 #   -32602/-32020/-32022（含 data.supported）、initialize 返回 404；
│                                 #   验证管理器可注册现代服务、列出工具、调用工具（校验 mcp-method/
│                                 #   mcp-name/信封头）、SSE 响应解析、分页、旧版服务仍走 SDK 路径、
│                                 #   现代/旧版均失败时保留旧版错误。
└── config.example.yaml           # [MODIFY] 在 mcpServers 注释中说明 http 传输同时支持旧版与现代
                                  #   无状态 MCP（2026-07-28）端点，自动识别，无需额外配置。
```

## 关键结构

```ts
export const MCP_STATELESS_PROTOCOL_VERSION = "2026-07-28";

export interface McpToolClient {
  listTools(): Promise<{ tools: Array<{ name: string; description?: string; inputSchema?: Record<string, unknown> }> }>;
  callTool(params: { name: string; arguments?: Record<string, unknown> }): Promise<{
    content?: unknown;
    structuredContent?: unknown;
    isError?: boolean;
  }>;
  close(): Promise<void>;
}

export interface StatelessHttpClientOptions {
  headers?: Record<string, string>;
  protocolVersion?: string; // 默认 MCP_STATELESS_PROTOCOL_VERSION
  fetch?: typeof fetch;
}
export class StatelessHttpMcpClient implements McpToolClient {
  constructor(url: URL, options?: StatelessHttpClientOptions);
  listTools(): Promise<{ tools: Array<{ name: string; description?: string; inputSchema?: Record<string, unknown> }> }>;
  callTool(params: { name: string; arguments?: Record<string, unknown> }): Promise<unknown>;
  close(): Promise<void>;
}
```

## Agent Extensions

### MCP

- **codegraph**
- Purpose: 通过 `codegraph_explore` 快速确认 `McpClientManager`、`types.ts`、`index.ts`、`app.ts` 等改动点的精确符号与调用关系，避免遗漏调用方
- Expected outcome: 获得改动文件及调用链的准确符号清单，确保 `McpToolClient` 抽象与现有 `Client` 用法完全兼容且无遗漏引用点