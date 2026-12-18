import { randomUUID } from "node:crypto";
import { Client, registerApp } from "@larksuiteoapi/node-sdk";
import type { SettingsStore } from "../settings/store.js";
import { HttpError } from "./http.js";
import type { FeishuAdapter } from "./adapters/feishu.js";
import type { FeishuAppInfo } from "./adapters/feishu.js";
import type { FeishuConnection } from "./feishu-connection.js";
import { logger } from "../logging/index.js";
import { describeFeishuError } from "./feishu-errors.js";

export type RegisterAppFn = typeof registerApp;
type RegisterResult = Awaited<ReturnType<RegisterAppFn>>;
type SetupStatus =
  | "waiting_scan"
  | "configuring"
  | "ready"
  | "completed"
  | "failed"
  | "expired"
  | "cancelled";

export interface FeishuSetupChat {
  id: string;
  name: string;
}

export type FeishuSetupWarningCode = "event_subscription" | "chat_listing";

export interface FeishuSetupSessionView {
  sessionId: string;
  status: SetupStatus;
  url?: string;
  expireIn?: number;
  chats?: FeishuSetupChat[];
  error?: string;
  warning?: FeishuSetupWarningCode;
  warningMessage?: string;
}

export interface FeishuSetupCompleteInput {
  sessionId: string;
  chats: string[];
  actors?: string[];
  botOpenId?: string;
  allowP2P?: boolean;
}

export interface FeishuConfigUpdateInput {
  chats: string[];
  actors: string[];
  botOpenId: string;
  allowP2P: boolean;
}

export interface FeishuEventSubscriptionStatus {
  state: "ok" | "warning" | "skipped";
  message?: string;
  checkedAt?: string;
}

export interface FeishuConfigDetails {
  config: {
    enabled: boolean;
    receiveMode: string;
    apiBaseUrl: string;
    appId: string;
    appSecretConfigured: boolean;
    verificationTokenConfigured: boolean;
    encryptKeyConfigured: boolean;
    chats: string[];
    actors: string[];
    botOpenId: string;
    allowP2P: boolean;
  };
  connection: ReturnType<FeishuConnection["snapshot"]>;
  appInfo: FeishuAppInfo;
  chats: FeishuSetupChat[];
  chatWarning?: string;
  eventSubscription?: FeishuEventSubscriptionStatus;
}

export interface FeishuSetupAppConfig {
  appId: string;
  appSecret: string;
  domain: string;
}

export type ConfigureAppFn = (input: FeishuSetupAppConfig) => Promise<void>;

export interface FeishuSetupOverrides {
  registerApp?: RegisterAppFn;
  configureApp?: ConfigureAppFn;
  qrWaitMs?: number;
}

interface Credentials {
  appId: string;
  appSecret: string;
  apiBaseUrl: string;
}

interface SetupSession {
  id: string;
  status: SetupStatus;
  controller: AbortController;
  url?: string;
  expiresAt?: number;
  chats: FeishuSetupChat[];
  credentials?: Credentials;
  error?: string;
  warning?: FeishuSetupWarningCode;
  warningMessage?: string;
  updatedAt: number;
  resolveQR?: (info: { url: string; expireIn: number }) => void;
  rejectQR?: (error: unknown) => void;
}

const ACTIVE: ReadonlySet<SetupStatus> = new Set([
  "waiting_scan",
  "configuring",
  "ready",
]);
const MAX_SESSIONS = 4;
const QR_WAIT_MS = 10_000;
const RETENTION_MS = 5 * 60_000;

async function configureApp(input: FeishuSetupAppConfig): Promise<void> {
  const client = new Client({
    appId: input.appId,
    appSecret: input.appSecret,
    domain: input.domain,
    source: "opensuperagent",
  });
  const result = await client.application.v7.applicationConfig.patch({
    path: { app_id: input.appId },
    data: {
      event: {
        subscription_type: "websocket",
        add_events: ["im.message.receive_v1"],
      },
    },
  });
  if (typeof result?.code === "number" && result.code !== 0)
    throw new HttpError(
      400,
      `Feishu app configuration failed (code ${result.code})`,
    );
}

/** One-click Feishu app registration using the official device authorization flow. */
export class FeishuSetupService {
  private readonly sessions = new Map<string, SetupSession>();
  private readonly cleaner: NodeJS.Timeout;
  private readonly registerAppFn: RegisterAppFn;
  private readonly configureAppFn: ConfigureAppFn;
  private readonly qrWaitMs: number;
  private subscriptionStatus: FeishuEventSubscriptionStatus = {
    state: "skipped",
  };
  private subscriptionIdentity = "";
  private subscriptionInFlight: Promise<FeishuEventSubscriptionStatus> | null =
    null;

  constructor(
    private readonly settings: SettingsStore,
    private readonly adapter: FeishuAdapter,
    private readonly connection: FeishuConnection,
    opts?: FeishuSetupOverrides,
  ) {
    this.registerAppFn = opts?.registerApp ?? registerApp;
    this.configureAppFn = opts?.configureApp ?? configureApp;
    this.qrWaitMs = opts?.qrWaitMs ?? QR_WAIT_MS;
    this.cleaner = setInterval(() => this.prune(), 30_000);
    this.cleaner.unref();
  }

  /**
   * Apply the long-connection event subscription. Safe to call repeatedly:
   * successful checks are cached per credential identity, failures are retried.
   */
  async ensureEventSubscription(
    credentials?: Credentials,
    force = false,
  ): Promise<FeishuEventSubscriptionStatus> {
    const config = this.settings.adapters.feishu;
    const target = credentials ?? {
      appId: config.appId,
      appSecret: config.appSecret,
      apiBaseUrl: config.apiBaseUrl,
    };
    if (
      !credentials &&
      (!config.enabled || config.receiveMode !== "websocket")
    ) {
      this.subscriptionStatus = {
        state: "skipped",
        checkedAt: new Date().toISOString(),
      };
      return this.subscriptionStatus;
    }
    if (!target.appId || !target.appSecret) {
      this.subscriptionStatus = {
        state: "skipped",
        checkedAt: new Date().toISOString(),
      };
      return this.subscriptionStatus;
    }
    if (this.subscriptionInFlight) return this.subscriptionInFlight;
    const identity = `${target.appId}:${target.appSecret}:${target.apiBaseUrl}`;
    if (
      !force &&
      this.subscriptionIdentity === identity &&
      this.subscriptionStatus.state === "ok"
    )
      return this.subscriptionStatus;
    const pending = (async () => {
      const checkedAt = new Date().toISOString();
      try {
        await this.configureAppFn({
          appId: target.appId,
          appSecret: target.appSecret,
          domain: target.apiBaseUrl.replace(/\/open-apis$/, ""),
        });
        this.subscriptionStatus = { state: "ok", checkedAt };
        this.subscriptionIdentity = identity;
      } catch (error) {
        const message = describeFeishuError(error, (text) =>
          this.settings.redact(text),
        ).slice(0, 500);
        this.subscriptionStatus = { state: "warning", message, checkedAt };
        this.subscriptionIdentity = "";
        logger.warn(`Feishu event subscription check failed: ${message}`);
      }
      return this.subscriptionStatus;
    })();
    this.subscriptionInFlight = pending;
    try {
      return await pending;
    } finally {
      if (this.subscriptionInFlight === pending) this.subscriptionInFlight = null;
    }
  }

  async start(): Promise<FeishuSetupSessionView> {
    this.prune();
    const active = [...this.sessions.values()].filter((s) => ACTIVE.has(s.status));
    if (active.length >= MAX_SESSIONS)
      throw new HttpError(429, "Too many Feishu setup sessions");
    const session: SetupSession = {
      id: randomUUID(),
      status: "waiting_scan",
      controller: new AbortController(),
      chats: [],
      updatedAt: Date.now(),
    };
    this.sessions.set(session.id, session);
    const qrReady = new Promise<{ url: string; expireIn: number }>(
      (resolve, reject) => {
        session.resolveQR = resolve;
        session.rejectQR = reject;
      },
    );
    let timer: NodeJS.Timeout | undefined;
    const qrTimeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new HttpError(504, "Feishu verification link timed out")),
        this.qrWaitMs,
      );
      timer.unref();
    });
    void this.register(session);
    try {
      await Promise.race([qrReady, qrTimeout]);
    } catch (error) {
      this.cancel(session.id);
      if (error instanceof HttpError) throw error;
      throw new HttpError(
        400,
        `Feishu app registration failed: ${describeFeishuError(error, (text) => this.settings.redact(text))}`,
      );
    } finally {
      if (timer) clearTimeout(timer);
    }
    return this.view(session);
  }

  status(sessionId: string): FeishuSetupSessionView {
    this.prune();
    const session = this.sessions.get(sessionId);
    if (!session) throw new HttpError(404, "Feishu setup session not found");
    return this.view(session);
  }

  cancel(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    if (ACTIVE.has(session.status)) {
      session.status = "cancelled";
      session.controller.abort();
      session.credentials = undefined;
    }
    session.updatedAt = Date.now();
  }

  async complete(input: FeishuSetupCompleteInput): Promise<FeishuSetupSessionView> {
    if (!input || typeof input.sessionId !== "string" || !input.sessionId)
      throw new HttpError(400, "Missing setup session id");
    const allowP2P = input.allowP2P === true;
    if (
      input.allowP2P !== undefined &&
      typeof input.allowP2P !== "boolean"
    )
      throw new HttpError(400, "Invalid Feishu direct message option");
    if (
      !Array.isArray(input.chats) ||
      input.chats.length > 200 ||
      !input.chats.every((chat) => typeof chat === "string" && chat.trim())
    )
      throw new HttpError(400, "Invalid Feishu chat allowlist");
    if (!input.chats.length && !allowP2P)
      throw new HttpError(
        400,
        "Select at least one accessible Feishu chat or enable direct messages",
      );
    if (
      input.actors !== undefined &&
      (!Array.isArray(input.actors) ||
        input.actors.length > 200 ||
        !input.actors.every((actor) => typeof actor === "string" && actor.trim()))
    )
      throw new HttpError(400, "Invalid Feishu actor allowlist");
    if (
      input.botOpenId !== undefined &&
      (typeof input.botOpenId !== "string" || input.botOpenId.length > 200)
    )
      throw new HttpError(400, "Invalid Feishu bot open id");
    this.prune();
    const session = this.sessions.get(input.sessionId);
    if (!session)
      throw new HttpError(404, "Feishu setup session not found");
    if (session.status !== "ready" || !session.credentials)
      throw new HttpError(409, "Feishu setup is not ready to save");
    const allowed = new Set(session.chats.map((chat) => chat.id));
    const chats = [...new Set(input.chats.map((chat) => chat.trim()))].filter(
      (chat) => allowed.has(chat),
    );
    if (input.chats.length && !chats.length)
      throw new HttpError(400, "Selected chats are not accessible to this bot");
    const credentials = session.credentials;
    await this.settings.saveAdapter("feishu", {
      enabled: true,
      receiveMode: "websocket",
      apiBaseUrl: credentials.apiBaseUrl,
      appId: credentials.appId,
      appSecret: credentials.appSecret,
      chats,
      actors: input.actors ?? [],
      botOpenId: input.botOpenId ?? "",
      allowP2P,
    });
    await this.ensureEventSubscription(credentials);
    this.connection.reconcile();
    session.credentials = undefined;
    session.status = "completed";
    session.updatedAt = Date.now();
    return this.view(session);
  }

  /** Aggregated read-only view for the Connections detail dialog. */
  async details(): Promise<FeishuConfigDetails> {
    const snapshot = this.settings.snapshot();
    const config = snapshot.adapters.feishu as unknown as Record<
      string,
      unknown
    >;
    const [appInfo, listing] = await Promise.all([
      this.adapter.appInfo(),
      this.adapter
        .testCredentials()
        .then((result) => result)
        .catch((error) => ({
          chats: [] as { id: string; name: string }[],
          warning: describeFeishuError(error, (text) =>
            this.settings.redact(text),
          ),
        })),
    ]);
    return {
      config: {
        enabled: config.enabled === true,
        receiveMode: String(config.receiveMode ?? "websocket"),
        apiBaseUrl: String(config.apiBaseUrl ?? ""),
        appId: String(config.appId ?? ""),
        appSecretConfigured: config.appSecretConfigured === true,
        verificationTokenConfigured: config.verificationTokenConfigured === true,
        encryptKeyConfigured: config.encryptKeyConfigured === true,
        chats: Array.isArray(config.chats) ? [...config.chats] : [],
        actors: Array.isArray(config.actors) ? [...config.actors] : [],
        botOpenId: String(config.botOpenId ?? ""),
        allowP2P: config.allowP2P === true,
      },
      connection: this.connection.snapshot(),
      appInfo,
      chats: listing.chats ?? [],
      ...(listing.warning ? { chatWarning: listing.warning } : {}),
      eventSubscription: { ...this.subscriptionStatus },
    };
  }

  /** Update local allow rules only; credentials stay read-only. */
  async updateRules(input: FeishuConfigUpdateInput): Promise<FeishuConfigDetails> {
    const invalid = (message: string): never => {
      throw new HttpError(400, message);
    };
    const list = (value: unknown, name: string): string[] => {
      if (!Array.isArray(value) || value.length > 200)
        invalid(`Invalid Feishu ${name}`);
      const result: string[] = [];
      for (const item of value as unknown[]) {
        if (typeof item !== "string" || !item.trim())
          invalid(`Invalid Feishu ${name}`);
        const trimmed = (item as string).trim();
        if (!result.includes(trimmed)) result.push(trimmed);
      }
      return result;
    };
    if (!input || typeof input !== "object") invalid("Missing Feishu update");
    const chats = list(input.chats, "chats");
    const actors = list(input.actors, "actors");
    if (typeof input.botOpenId !== "string" || input.botOpenId.length > 200)
      invalid("Invalid Feishu bot open id");
    if (typeof input.allowP2P !== "boolean")
      invalid("Invalid Feishu direct message option");
    await this.settings.saveAdapter("feishu", {
      chats,
      actors,
      botOpenId: input.botOpenId.trim(),
      allowP2P: input.allowP2P,
    });
    await this.ensureEventSubscription();
    this.connection.reconcile();
    return this.details();
  }

  stop(): void {
    clearInterval(this.cleaner);
    for (const session of this.sessions.values())
      if (ACTIVE.has(session.status)) session.controller.abort();
    this.sessions.clear();
  }

  private async register(session: SetupSession): Promise<void> {
    try {
      const result = await this.registerAppFn({
        source: "opensuperagent",
        createOnly: true,
        signal: session.controller.signal,
        appPreset: {
          name: "OpenSuperAgent-{user}",
          desc: "OpenSuperAgent Feishu bot authorized by {user}",
        },
        addons: {
          preset: false,
          scopes: {
            tenant: [
              "im:message:send_as_bot",
              "im:message:readonly",
              "im:resource",
              "im:chat:readonly",
              "application:application:patch",
            ],
          },
          events: { items: { tenant: ["im.message.receive_v1"] } },
        },
        onQRCodeReady: (info) => {
          session.url = info.url;
          session.expiresAt = Date.now() + Math.max(0, info.expireIn) * 1000;
          session.updatedAt = Date.now();
          const resolve = session.resolveQR;
          session.resolveQR = undefined;
          session.rejectQR = undefined;
          resolve?.(info);
        },
      });
      await this.finish(session, result);
    } catch (error) {
      this.fail(session, error);
    }
  }

  private async finish(session: SetupSession, result: RegisterResult): Promise<void> {
    if (session.status !== "waiting_scan") return;
    session.status = "configuring";
    session.updatedAt = Date.now();
    try {
      const appId = result.client_id;
      const appSecret = result.client_secret;
      if (!appId || !appSecret)
        throw new HttpError(400, "Feishu returned incomplete app credentials");
      const isLark = result.user_info?.tenant_brand === "lark";
      const domain = isLark
        ? "https://open.larksuite.com"
        : "https://open.feishu.cn";
      const configuredBase = this.settings.adapters.feishu.apiBaseUrl;
      const apiBaseUrl = isLark
        ? `${domain}/open-apis`
        : configuredBase || `${domain}/open-apis`;
      // The self-built app cannot always patch its own event subscription
      // (requires the application:application scope approved manually).
      // Keep the setup usable and tell the user to finish it in the console.
      const subscription = await this.ensureEventSubscription({
        appId,
        appSecret,
        apiBaseUrl,
      });
      if (subscription.state === "warning") {
        session.warning = "event_subscription";
        session.warningMessage = subscription.message;
      }
      let chats: FeishuSetupChat[] = [];
      let listingWarning: string | undefined;
      try {
        const probe = await this.adapter.testCredentials({
          appId,
          appSecret,
          apiBaseUrl,
        });
        chats = probe.chats;
        listingWarning = probe.warning;
      } catch (error) {
        // Missing chat-read scopes must not block credential saving or p2p setup.
        session.warning = "chat_listing";
        listingWarning = describeFeishuError(error, (text) =>
          this.settings.redact(text),
        );
        logger.warn(`Feishu chat listing failed: ${listingWarning}`);
      }
      if (listingWarning && !chats.length) {
        session.warning ??= "chat_listing";
        session.warningMessage = listingWarning;
      }
      session.credentials = { appId, appSecret, apiBaseUrl };
      session.chats = chats;
      session.status = "ready";
      session.error = undefined;
      session.updatedAt = Date.now();
    } catch (error) {
      this.fail(session, error);
    }
  }

  private fail(session: SetupSession, error: unknown): void {
    if (!ACTIVE.has(session.status)) return;
    session.status = "failed";
    session.error = describeFeishuError(error, (text) =>
      this.settings.redact(text),
    );
    session.credentials = undefined;
    session.updatedAt = Date.now();
    const reject = session.rejectQR;
    session.resolveQR = undefined;
    session.rejectQR = undefined;
    reject?.(error);
  }

  private prune(): void {
    const now = Date.now();
    for (const [id, session] of this.sessions) {
      if (
        session.status === "waiting_scan" &&
        session.expiresAt !== undefined &&
        now > session.expiresAt
      ) {
        session.status = "expired";
        session.controller.abort();
        session.updatedAt = now;
      }
      if (
        !ACTIVE.has(session.status) &&
        now - session.updatedAt > RETENTION_MS
      )
        this.sessions.delete(id);
    }
  }

  private view(session: SetupSession): FeishuSetupSessionView {
    const remaining =
      session.status === "waiting_scan" && session.expiresAt !== undefined
        ? Math.max(0, Math.ceil((session.expiresAt - Date.now()) / 1000))
        : undefined;
    return {
      sessionId: session.id,
      status: session.status,
      ...(session.url && session.status === "waiting_scan"
        ? { url: session.url }
        : {}),
      ...(remaining !== undefined ? { expireIn: remaining } : {}),
      ...(session.status === "ready" ? { chats: [...session.chats] } : {}),
      ...(session.error && session.status === "failed"
        ? { error: session.error }
        : {}),
      ...(session.warning &&
      (session.status === "ready" || session.status === "completed")
        ? {
            warning: session.warning,
            ...(session.warningMessage
              ? { warningMessage: session.warningMessage }
              : {}),
          }
        : {}),
    };
  }
}
