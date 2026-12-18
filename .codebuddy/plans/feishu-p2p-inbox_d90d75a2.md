---
name: feishu-p2p-inbox
overview: 解决飞书单聊(p2p)消息收不到、不进 inbox 的问题：让事件订阅可被配置/校验并在界面暴露，修复诊断占位符。
todos:
  - id: subscription-service
    content: 在 feishu-setup.ts 抽取并公开事件订阅检查与修复方法，持久化告警
    status: completed
  - id: lifecycle-api
    content: 在 app.ts 与 server.ts 接入启动/重连自动检查及修复端点
    status: completed
    dependencies:
      - subscription-check
  - id: frontend-repair
    content: 在 api.ts 与 FeishuConfigDialog 增加订阅告警展示和一键修复
    status: completed
    dependencies:
      - subscription-check
      - lifecycle-api
  - id: i18n-copy
    content: 修复 lastEvent 占位符并补充中英文订阅告警文案
    status: completed
    dependencies:
      - frontend-repair
  - id: tests
    content: 补充订阅检查、修复失败与端点返回的单测
    status: completed
    dependencies:
      - subscription-check
      - lifecycle-api
      - frontend-repair
---

## User Requirements

- Resolve the issue where direct (p2p) messages sent by a user to the Feishu bot are not received and never enter the inbox.
- Connection diagnostics show `Connected`, `Events received in this process: 0`, `Ignored: 0`, `allowP2P=true`, and the relevant Feishu permissions have already been granted.
- First prioritize the p2p case; group-chat behavior remains out of scope for this round.
- Make the root cause visible and repairable from the product UI instead of requiring users to guess at Feishu console settings.

## Product Overview

The Feishu connection appears healthy in the UI, but no `im.message.receive_v1` events ever reach the adapter, so there is nothing for the ingress router to place into the inbox. The product should tell users when the app's event subscription is misconfigured and let them re-apply it.

## Core Features

- Automatically verify and re-apply the Feishu event subscription (`websocket` + `im.message.receive_v1`) on startup, reconnect, and manual repair.
- Surface a persistent, actionable event-subscription warning in the Feishu connection details dialog.
- Provide a one-click "repair event subscription" action that reports success/failure without exposing credentials.
- Fix the visible `{{v0}}` placeholder in the "Latest event" diagnostic line.

## Tech Stack

- Existing Node.js + TypeScript backend with a custom `node:http` API server and `node:test` based tests.
- Existing React + TypeScript + Tailwind frontend.
- Existing `@larksuiteoapi/node-sdk` `WSClient` / `EventDispatcher` for Feishu long connections.
- Existing settings store (`backend/src/settings/store.ts`) for read-only config loaded from `backend/config.yaml`; do not introduce new persistence layers.

## Implementation Approach

The p2p ingestion code path is already correct and covered by a real-SDK test in `backend/test/feishu-websocket.test.ts`. Diagnostics (`Connected` with zero received and zero ignored events) prove that no `im.message.receive_v1` event is delivered at all, so the bottleneck is upstream: the Feishu app's event subscription is not set to long connection / does not include the receive event, and the current `event_subscription` warning only exists transiently inside a one-click setup session.

Strategy: reuse the existing `configureAppFn` injection in `FeishuSetupService` to re-apply the subscription using saved credentials, expose a persistent status through `details()`, call it automatically at safe lifecycle points, and add a manual repair endpoint and button. Do not change `normalizeEvent()`, `Ingress.accept()`, or routing logic.

Key decisions and trade-offs:

- Reuse `configureAppFn` rather than calling the SDK directly so existing setup tests can inject failures and keep secrets out of logs.
- Run the automatic check fire-and-forget on startup/reconnect to avoid delaying server boot; manual repair awaits the result.
- Add a new `POST` endpoint instead of `PUT` because `/api/settings/adapters/*` writes are deliberately read-only in `server.ts:174-185`.
- Keep the one-click wizard behavior unchanged; merely persist and re-surface its warning information.
- Feishu may require publishing a new app version for subscription changes to take effect; the UI warning must say so because code cannot publish versions.

Performance and reliability:

- Subscription patching happens only on startup, reconnect, and explicit user action, never in the event hot path; no per-message overhead.
- Failures are caught, redacted via `settings.redact()`, and stored as a short warning string; avoid logging request bodies or tokens.
- Repair must be idempotent: re-applying the same `add_events` is safe, and repeated clicks must not reconnect or restart pumps.

## Implementation Notes

- Grounded reuse: `configureApp()` and `FeishuSetupOverrides.configureApp` already exist in `backend/src/channels/feishu-setup.ts`; keep the override-based testability.
- Derive SDK `domain` from `apiBaseUrl.replace(/\/open-apis$/, "")`, matching `FeishuConnection.reconcile()`.
- `FeishuConfigDialog.load()` already refreshes `details()`; reuse it after repair instead of duplicating fetch logic.
- Blast radius control: preserve backward compatibility of `FeishuConfigDetails` by adding optional fields only; keep `FeishuConnection.snapshot()` shape stable.
- No new dependencies, no schema migrations, no config file changes required.
- Tests should extend `backend/test/feishu-setup.test.ts` where `configureApp` overrides and API harness already exist; keep `feishu-websocket.test.ts` as the regression guard for event ingestion.

## Architecture Design

```mermaid
flowchart LR
  A[App start / reconnect / manual repair] --> B[FeishuSetupService.ensureEventSubscription]
  B --> C[configureApp applicationConfig.patch]
  C --> D[persist warning status in memory]
  D --> E[GET feishu/details]
  E --> F[Config dialog warning + repair button]
```

The service owns subscription repair and warning state; the API server only exposes it; the frontend only displays it and triggers manual repair. The existing WebSocket connection and ingress paths remain unchanged.

## Directory Structure

```text
backend/
├── src/
│   ├── channels/
│   │   └── feishu-setup.ts             # [MODIFY] Extract a reusable, public ensureEventSubscription(credentials?) that calls configureApp with websocket + im.message.receive_v1; store redacted warning state and checkedAt; include it in details(); re-check after complete()/updateRules().
│   ├── api/
│   │   └── server.ts                   # [MODIFY] Add POST /api/settings/adapters/feishu/ensure-events near existing Feishu endpoints, returning details/status; keep outside the read-only settings write gate.
│   └── app.ts                          # [MODIFY] After feishuConnection.reconcile() in start(), fire-and-forget ensureEventSubscription() with logger warning on failure; do not block startup.
├── test/
│   ├── feishu-setup.test.ts            # [MODIFY] Add tests for successful subscription repair, failed patch warning, details() exposure, and complete()/updateRules() re-check using configureApp overrides.
│   └── (existing) feishu-websocket.test.ts # [UNCHANGED] Regression guard for real-SDK p2p event ingestion.
frontend/
├── src/
│   ├── api.ts                          # [MODIFY] Add optional FeishuEventSubscription to FeishuConfigDetails and api.feishuEnsureEvents() calling the new POST endpoint.
│   ├── components/
│   │   └── FeishuConfigDialog.tsx      # [MODIFY] Show event-subscription warning with publish-version guidance, add repair button, reuse load() after repair, and fix the lastEvent placeholder usage.
│   └── locales/
│       ├── zh.ts                       # [MODIFY] Remove {{v0}} from adapter.lastEvent and add keys for subscription warning/repair messages.
│       └── en.ts                       # [MODIFY] Same i18n changes as zh.ts in English.
```

## Key Code Structures

```ts
export interface FeishuEventSubscriptionStatus {
  state: "ok" | "warning" | "skipped";
  message?: string;      // Redacted, user-actionable hint
  checkedAt?: string;
}
```

Add this as an optional field `eventSubscription?: FeishuEventSubscriptionStatus` on `FeishuConfigDetails` on both backend and frontend to preserve compatibility.