import { z } from "zod";
import { mergeModelParams } from "../llm/sampling.js";
import type { LlmConfig } from "../llm/types.js";
import type { AppConfig } from "../config.js";
import type { WorkerDefinitionSpec } from "../types.js";
import { createRedactor, type Redactor } from "../logging/index.js";
import { DEFAULT_MAX_TOKENS } from "../defaults.js";

const httpUrl = z
  .string()
  .trim()
  .url()
  .refine((s) => {
    try {
      const u = new URL(s);
      return (
        ["https:", "http:"].includes(u.protocol) &&
        !u.username &&
        !u.password &&
        !u.search &&
        !u.hash
      );
    } catch {
      return false;
    }
  }, "Use an HTTP(S) URL without credentials, query or fragment")
  .transform((s) => s.replace(/\/+$/, ""));
const names = z.array(z.string().trim().min(1).max(200)).max(200);
const samplingParams = z
  .record(z.string().min(1).max(100), z.union([z.string(), z.number(), z.boolean()]))
  .default({});
export const ProviderSchema = z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,60}$/),
  name: z.string().trim().min(1).max(100),
  protocol: z
    .enum(["openai-compatible", "anthropic"])
    .default("openai-compatible"),
  baseUrl: httpUrl,
  apiKey: z.string().max(4096).default(""),
  models: names.default([]),
  maxTokens: z.number().int().min(64).max(262144).default(DEFAULT_MAX_TOKENS),
  contextWindow: z.number().int().min(1000).max(2000000).optional(),
  temperature: z.number().min(0).max(2).optional(),
  topP: z.number().min(0).max(1).optional(),
  samplingParams,
});
export type Provider = z.infer<typeof ProviderSchema>;

/** Model parameters shared by providers, role selections and definitions. */
export const ModelParamsSchema = z.object({
  maxTokens: z.number().int().min(64).max(262144).optional(),
  contextWindow: z.number().int().min(1000).max(2000000).optional(),
  temperature: z.number().min(0).max(2).optional(),
  topP: z.number().min(0).max(1).optional(),
  samplingParams: z
    .record(z.string().min(1).max(100), z.union([z.string(), z.number(), z.boolean()]))
    .optional(),
});
export type ModelParams = z.infer<typeof ModelParamsSchema>;

/** Derive a stable runtime provider id from a display name. */
export function providerIdFromName(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-zA-Z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "provider"
  );
}

export const ModelSelectionSchema = z.object({
  providerId: z.string(),
  model: z.string().trim().min(1).max(200),
  modelParams: ModelParamsSchema.optional(),
});
export type ModelSelection = z.infer<typeof ModelSelectionSchema>;
export const RoutingSchema = z.object({
  router: ModelSelectionSchema.nullable(),
  worker: ModelSelectionSchema.nullable(),
  // Optional: falls back to the Router route when unset.
  watchdog: ModelSelectionSchema.nullable().default(null),
  // Optional: one-shot utility calls (timing analysis); falls back to Router.
  analysis: ModelSelectionSchema.nullable().default(null),
  profiles: z.record(z.string(), ModelSelectionSchema).default({}),
});
export type ModelRouting = z.infer<typeof RoutingSchema>;
const GithubSchema = z.object({
  enabled: z.boolean().default(false),
  apiBaseUrl: httpUrl.default("https://api.github.com"),
  token: z.string().max(4096).default(""),
  webhookSecret: z.string().max(4096).default(""),
  repos: names.default([]),
  actors: names.default([]),
  botLogin: z.string().max(200).default(""),
  mention: z.string().min(1).max(100).default("@opensuperagent"),
});
const FeishuSchema = z.object({
  enabled: z.boolean().default(false),
  receiveMode: z.enum(["websocket", "webhook"]).default("websocket"),
  apiBaseUrl: httpUrl.default("https://open.feishu.cn/open-apis"),
  appId: z.string().max(200).default(""),
  appSecret: z.string().max(4096).default(""),
  verificationToken: z.string().max(4096).default(""),
  encryptKey: z.string().max(4096).default(""),
  chats: names.default([]),
  actors: names.default([]),
  botOpenId: z.string().max(200).default(""),
  allowP2P: z.boolean().default(false),
});
const WebhookSchema = z.object({
  enabled: z.boolean().default(false),
  secret: z.string().max(4096).default(""),
  callbackUrl: z.union([httpUrl, z.literal("")]).default(""),
  outboundSecret: z.string().max(4096).default(""),
  actors: names.default([]),
});
export const AdaptersSchema = z.object({
  github: GithubSchema.prefault({}),
  feishu: FeishuSchema.prefault({}),
  webhook: WebhookSchema.prefault({}),
});
export type AdaptersConfig = z.infer<typeof AdaptersSchema>;
export interface SettingsPersistence {
  load(): Promise<{ adapters?: unknown; revision?: number } | null>;
  save(data: { adapters: AdaptersConfig; revision: number }): Promise<void>;
}
const Schema = z.object({
  version: z.literal(1).default(1),
  revision: z.number().int().default(0),
  providers: z.array(ProviderSchema).default([]),
  routing: RoutingSchema.default({
    router: null,
    worker: null,
    watchdog: null,
    analysis: null,
    profiles: {},
  }),
  adapters: AdaptersSchema.prefault({}),
});
type Settings = z.infer<typeof Schema>;

/** Extract only explicitly set model parameters from a definition. */
function definitionModelParams(def: WorkerDefinitionSpec): ModelParams | undefined {
  const params: ModelParams = {};
  for (const key of ["maxTokens", "contextWindow", "temperature", "topP"] as const)
    if (def[key] !== undefined) params[key] = def[key];
  if (def.samplingParams && Object.keys(def.samplingParams).length)
    params.samplingParams = def.samplingParams;
  return Object.keys(params).length ? params : undefined;
}

const secretFields = {
  github: ["token", "webhookSecret"],
  feishu: ["appSecret", "verificationToken", "encryptKey"],
  webhook: ["secret", "outboundSecret"],
} as const;
export class SettingsError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

/** Build the runtime settings directly from the parsed config.yaml. */
function configState(config: AppConfig): Settings {
  const providers = config.providers.map((provider) =>
    ProviderSchema.parse({ ...provider, id: providerIdFromName(provider.name) }),
  );
  const selection = (
    role: string,
    providerRef: string | undefined,
    model: string | undefined,
  ) => {
    if (!model) return null;
    const provider = providerRef
      ? providers.find(
          (p) => p.name === providerRef || p.id === providerIdFromName(providerRef),
        )
      : providers.find((p) => p.models.includes(model));
    if (!provider)
      throw new SettingsError(
        `Provider not found for ${role} model route: ${providerRef ?? model}`,
        404,
      );
    return { providerId: provider.id, model };
  };
  return Schema.parse({
    providers,
    routing: {
      router: selection("router", config.router.provider, config.router.model),
      worker: selection("worker", config.worker.provider, config.worker.model),
      watchdog: selection("watchdog", config.watchdog.provider, config.watchdog.model),
      analysis: selection(
        "analysis",
        config.analysis?.provider,
        config.analysis?.model,
      ),
      profiles: {},
    },
    adapters: config.connections ?? {},
  });
}

/** Secrets are never returned to the browser. config.yaml is the initial source of truth. */
export class SettingsStore {
  private state: Settings;
  private activeRedactor: Redactor;
  private readonly persistence?: SettingsPersistence;

  private constructor(state: Settings, persistence?: SettingsPersistence) {
    this.state = state;
    this.persistence = persistence;
    this.activeRedactor = createRedactor({ secrets: () => this.knownSecrets() });
  }

  static async open(
    config: AppConfig,
    persistence?: SettingsPersistence,
  ): Promise<SettingsStore> {
    const state = configState(config);
    if (persistence) {
      const stored = await persistence.load();
      if (stored?.adapters && typeof stored.adapters === "object")
        state.adapters = AdaptersSchema.parse({
          ...state.adapters,
          ...(stored.adapters as Record<string, unknown>),
        });
      if (typeof stored?.revision === "number") state.revision = stored.revision;
    }
    const instance = new SettingsStore(state, persistence);
    instance.assertAdaptersValid(instance.state.adapters);
    return instance;
  }
  get adapters(): AdaptersConfig {
    return structuredClone(this.state.adapters);
  }
  get routing(): ModelRouting {
    return structuredClone(this.state.routing);
  }
  get ready(): boolean {
    return !!this.state.routing.router && !!this.state.routing.worker;
  }
  get redactor(): Redactor {
    return this.activeRedactor;
  }
  /** Let the app share one redactor across settings, events and loggers. */
  useRedactor(redactor: Redactor): void {
    this.activeRedactor = redactor;
  }
  snapshot() {
    const adapters = structuredClone(this.state.adapters) as unknown as Record<
      string,
      Record<string, unknown>
    >;
    for (const [name, fields] of Object.entries(secretFields))
      for (const key of fields) {
        adapters[name]![`${key}Configured`] = !!adapters[name]![key];
        delete adapters[name]![key];
      }
    return {
      revision: this.state.revision,
      providers: this.state.providers.map(({ apiKey, ...provider }) => ({
        ...provider,
        apiKeyConfigured: !!apiKey,
      })),
      routing: this.routing,
      adapters,
    };
  }
  provider(id: string): Provider {
    const p = this.state.providers.find((p) => p.id === id);
    if (!p) throw new SettingsError("Provider not found", 404);
    return structuredClone(p);
  }
  async saveProvider(input: unknown) {
    const raw = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
    const incoming = ProviderSchema.parse(input);
    const existing = this.state.providers.find((p) => p.id === incoming.id);
    // Preserve config-seeded model parameters when an older console client
    // edits a provider without sending them.
    const provider = {
      ...incoming,
      apiKey: incoming.apiKey || existing?.apiKey || "",
      contextWindow:
        "contextWindow" in raw ? incoming.contextWindow : existing?.contextWindow,
      temperature: "temperature" in raw ? incoming.temperature : existing?.temperature,
      topP: "topP" in raw ? incoming.topP : existing?.topP,
      samplingParams:
        "samplingParams" in raw ? incoming.samplingParams : (existing?.samplingParams ?? {}),
    };
    const next = structuredClone(this.state);
    next.providers = [
      ...next.providers.filter((p) => p.id !== provider.id),
      provider,
    ];
    await this.commit(next);
    return this.snapshot();
  }
  async removeProvider(id: string) {
    if (
      [
        this.state.routing.router,
        this.state.routing.worker,
        this.state.routing.watchdog,
        this.state.routing.analysis,
        ...Object.values(this.state.routing.profiles),
      ].some((s) => s?.providerId === id)
    )
      throw new SettingsError("Provider is in use by a model route", 409);
    const next = structuredClone(this.state);
    next.providers = next.providers.filter((p) => p.id !== id);
    await this.commit(next);
    return this.snapshot();
  }
  async saveRouting(input: unknown) {
    const raw = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
    // Old console clients omit watchdog/analysis; preserve the seeded values so
    // saving Router/Worker does not silently drop those routes.
    const seeded =
      "watchdog" in raw && "analysis" in raw
        ? input
        : {
            ...raw,
            watchdog:
              "watchdog" in raw ? raw.watchdog : this.state.routing.watchdog,
            analysis:
              "analysis" in raw ? raw.analysis : this.state.routing.analysis,
          };
    const routing = RoutingSchema.parse(seeded);
    // Console clients do not send definition-seeded model params; keep them.
    const preserveParams = (
      selection: ModelSelection | null,
      existing?: ModelSelection | null,
    ) => {
      if (selection && selection.modelParams === undefined && existing?.modelParams)
        selection.modelParams = existing.modelParams;
    };
    preserveParams(routing.router, this.state.routing.router);
    preserveParams(routing.worker, this.state.routing.worker);
    preserveParams(routing.watchdog, this.state.routing.watchdog);
    preserveParams(routing.analysis, this.state.routing.analysis);
    for (const [name, selection] of Object.entries(routing.profiles))
      preserveParams(selection, this.state.routing.profiles[name]);
    if (!!routing.router !== !!routing.worker)
      throw new SettingsError(
        "Configure both Router and default Worker models",
      );
    for (const s of [
      routing.router,
      routing.worker,
      routing.watchdog,
      routing.analysis,
      ...Object.values(routing.profiles),
    ])
      if (s) this.provider(s.providerId);
    await this.commit({ ...structuredClone(this.state), routing });
    return this.snapshot();
  }
  async saveAdapter(name: string, input: unknown) {
    if (!["github", "feishu", "webhook"].includes(name))
      throw new SettingsError("Unknown adapter", 404);
    const patch = input as Record<string, unknown>;
    const current = this.state.adapters[name as keyof AdaptersConfig];
    const merged = { ...current, ...patch } as Record<string, unknown>;
    for (const key of secretFields[name as keyof typeof secretFields])
      if (patch[key] === "" || patch[key] == null)
        merged[key] = (current as Record<string, unknown>)[key];
    const adapters = AdaptersSchema.parse({
      ...this.state.adapters,
      [name]: merged,
    });
    this.assertAdaptersValid(adapters);
    await this.commit({ ...structuredClone(this.state), adapters });
    return this.snapshot();
  }
  private assertAdaptersValid(adapters: AdaptersConfig) {
    const g = adapters.github,
      f = adapters.feishu,
      w = adapters.webhook;
    if (
      f.enabled &&
      f.receiveMode === "websocket" &&
      !/^cli_[0-9a-fA-F]{16}$/.test(f.appId)
    )
      throw new SettingsError(
        "Feishu SDK long connections require a self-built App ID (cli_ followed by 16 hex characters)",
      );
    if (
      g.enabled &&
      (!g.token || !g.webhookSecret || !g.repos.length || !g.actors.length)
    )
      throw new SettingsError(
        "GitHub requires token, webhook secret, repository and actor allowlists",
      );
    if (
      f.enabled &&
      (!f.appId ||
        !f.appSecret ||
        (!f.chats.length && !f.allowP2P) ||
        (f.receiveMode === "webhook" && !f.verificationToken))
    )
      throw new SettingsError(
        "Feishu requires app credentials and allowed chat IDs (or direct messages enabled); Webhook mode also requires a verification token",
      );
    if (w.enabled && (!w.secret || !w.callbackUrl || !w.outboundSecret))
      throw new SettingsError(
        "Webhook requires inbound secret, callback URL and outbound secret",
      );
  }
  resolve(
    owner: "router" | "worker" | "watchdog" | "analysis",
    profile?: string,
  ): LlmConfig {
    const route =
      owner === "router"
        ? this.state.routing.router
        : owner === "watchdog"
          ? this.state.routing.watchdog ?? this.state.routing.router
          : owner === "analysis"
            ? this.state.routing.analysis ?? this.state.routing.router
            : (profile && this.state.routing.profiles[profile]) ||
              this.state.routing.worker;
    if (!route) throw new SettingsError(`No model configured for ${owner}`);
    const provider = this.provider(route.providerId);
    return mergeModelParams(
      {
        provider: provider.id,
        protocol: provider.protocol,
        baseUrl: provider.baseUrl,
        apiKey: provider.apiKey,
        routerModel: route.model,
        workerModel: route.model,
        maxTokens: provider.maxTokens,
        contextWindow: provider.contextWindow,
        temperature: provider.temperature,
        topP: provider.topP,
        samplingParams: provider.samplingParams,
      },
      route.modelParams,
    );
  }
  /**
   * Resolve a worker definition directly from its provider/model fields.
   * Definitions are expanded from environment variables at import time, so
   * `def.model` is a concrete model id rather than a routing profile key.
   * Legacy profile keys remain supported as a fallback.
   */
  resolveDefinition(def: WorkerDefinitionSpec): LlmConfig {
    if (def.model && this.state.routing.profiles[def.model])
      return this.resolve("worker", def.model);
    const match = def.provider
      ? this.state.providers.find(
          (p) =>
            p.name === def.provider ||
            p.id === providerIdFromName(def.provider!),
        )
      : undefined;
    const route = match
      ? { providerId: match.id, model: def.model || match.models[0] }
      : this.state.routing.worker;
    if (!route?.model)
      throw new SettingsError(`No model configured for worker ${def.id}`);
    const provider = this.provider(route.providerId);
    const params = match ? definitionModelParams(def) : route.modelParams;
    return mergeModelParams(
      {
        provider: provider.id,
        protocol: provider.protocol,
        baseUrl: provider.baseUrl,
        apiKey: provider.apiKey,
        routerModel: route.model,
        workerModel: route.model,
        maxTokens: provider.maxTokens,
        contextWindow: provider.contextWindow,
        temperature: provider.temperature,
        topP: provider.topP,
        samplingParams: provider.samplingParams,
      },
      params,
    );
  }
  /** Known secret literals from runtime settings, exposed to the app redactor. */
  knownSecrets(): string[] {
    return [
      ...this.state.providers.map((p) => p.apiKey),
      ...Object.entries(secretFields).flatMap(([name, keys]) =>
        keys.map(
          (key) =>
            (
              this.state.adapters[name as keyof AdaptersConfig] as Record<
                string,
                unknown
              >
            )[key] as string,
        ),
      ),
    ];
  }
  redact(message: string): string {
    return this.activeRedactor.text(message);
  }
  private async commit(next: Settings): Promise<void> {
    next.revision = this.state.revision + 1;
    if (this.persistence)
      await this.persistence.save({ adapters: next.adapters, revision: next.revision });
    this.state = next;
  }
}
