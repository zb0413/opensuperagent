import { z } from "zod";
import { mergeModelParams } from "../llm/sampling.js";
import type { LlmConfig } from "../llm/types.js";
import type { Store } from "../storage/index.js";
import type { SettingsRepo } from "../storage/repos/settings.js";
import type { WorkerDefinitionSpec } from "../types.js";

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
  maxTokens: z.number().int().min(64).max(262144).default(8192),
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
const Schema = z.object({
  version: z.literal(1).default(1),
  revision: z.number().int().default(0),
  providers: z.array(ProviderSchema).default([]),
  routing: RoutingSchema.default({
    router: null,
    worker: null,
    watchdog: null,
    profiles: {},
  }),
  adapters: AdaptersSchema.prefault({}),
});
type Settings = z.infer<typeof Schema>;

const ModelSeedSchema = z.object({
  providers: z.array(ProviderSchema).default([]),
  routing: z
    .object({
      router: ModelSelectionSchema.nullable().optional(),
      worker: ModelSelectionSchema.nullable().optional(),
      watchdog: ModelSelectionSchema.nullable().optional(),
    })
    .prefault({}),
});

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  if (a && b && typeof a === "object" && typeof b === "object") {
    const aKeys = Object.keys(a);
    const bKeys = Object.keys(b);
    return (
      aKeys.length === bKeys.length &&
      aKeys.every(
        (key) =>
          bKeys.includes(key) &&
          deepEqual(
            (a as Record<string, unknown>)[key],
            (b as Record<string, unknown>)[key],
          ),
      )
    );
  }
  return false;
}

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

/** Secrets are never returned to the browser. Settings are persisted in the database. */
export class SettingsStore {
  private state: Settings;
  private writes: Promise<void> = Promise.resolve();

  private constructor(
    private readonly repo: SettingsRepo,
    state: Settings,
  ) {
    this.state = state;
  }

  static async open(
    store: Store,
    legacy: LlmConfig | null = null,
  ): Promise<SettingsStore> {
    const row = await store.settings.get();
    if (row)
      return new SettingsStore(store.settings, Schema.parse(JSON.parse(row.data)));

    const state = Schema.parse({});
    if (legacy) {
      const provider = ProviderSchema.parse({
        id: legacy.provider.replace(/[^a-zA-Z0-9_-]/g, "-") || "legacy",
        name: legacy.provider,
        protocol: legacy.protocol ?? "openai-compatible",
        baseUrl: legacy.baseUrl,
        apiKey: legacy.apiKey,
        models: [...new Set([legacy.routerModel, legacy.workerModel])],
        maxTokens: legacy.maxTokens,
      });
      state.providers = [provider];
      state.routing = {
        router: { providerId: provider.id, model: legacy.routerModel },
        worker: { providerId: provider.id, model: legacy.workerModel },
        watchdog: null,
        profiles: {},
      };
    }
    const instance = new SettingsStore(store.settings, state);
    if (legacy) await instance.repo.upsert(state, new Date().toISOString());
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
    // Old console clients omit watchdog; preserve the seeded value so saving
    // Router/Worker does not silently drop the Watchdog route.
    const routing = RoutingSchema.parse(
      "watchdog" in raw ? input : { ...raw, watchdog: this.state.routing.watchdog },
    );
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
  /**
   * Seed channel settings that have not been configured yet. Adapters already
   * set up from the console are never overwritten. Returns whether a write
   * happened, so repeated startup stays idempotent.
   */
  async seedConnections(input: unknown): Promise<boolean> {
    const incoming = AdaptersSchema.parse(input);
    const defaults = AdaptersSchema.parse({});
    const adapters = structuredClone(this.state.adapters);
    let changed = false;
    for (const name of ["github", "feishu", "webhook"] as const) {
      if (!deepEqual(adapters[name], defaults[name])) continue;
      if (deepEqual(incoming[name], defaults[name])) continue;
      this.assertAdaptersValid(AdaptersSchema.parse({ [name]: incoming[name] }));
      Object.assign(adapters, { [name]: incoming[name] });
      changed = true;
    }
    if (!changed) return false;
    await this.commit({ ...structuredClone(this.state), adapters });
    return true;
  }
  /**
   * Seed providers and role routes that have not been configured yet. Provider
   * ids and null role selections define "unconfigured"; console settings are
   * never overwritten. Returns whether a write happened (idempotent).
   */
  async seedModels(input: unknown): Promise<boolean> {
    const incoming = ModelSeedSchema.parse(input);
    const next = structuredClone(this.state);
    let changed = false;
    for (const provider of incoming.providers) {
      if (next.providers.some((p) => p.id === provider.id)) continue;
      next.providers.push(provider);
      changed = true;
    }
    for (const role of ["router", "worker", "watchdog"] as const) {
      const selection = incoming.routing[role];
      if (!selection || next.routing[role]) continue;
      next.routing[role] = selection;
      changed = true;
    }
    if (!changed) return false;
    for (const role of ["router", "worker", "watchdog"] as const) {
      const selection = next.routing[role];
      if (selection && !next.providers.some((p) => p.id === selection.providerId))
        throw new SettingsError(
          `Provider not found for ${role} model route: ${selection.providerId}`,
          404,
        );
    }
    await this.commit(next);
    return true;
  }
  /**
   * Initialize worker model profiles from worker definitions. A definition's
   * `provider` selects a configured provider by name (or derived id), `model`
   * names the profile, and its optional model params seed the route. Existing
   * profiles configured from the console are never overwritten (idempotent).
   */
  async seedDefinitionModels(
    definitions: readonly WorkerDefinitionSpec[],
    defaultModel?: string,
  ): Promise<boolean> {
    const next = structuredClone(this.state);
    let changed = false;
    for (const def of definitions) {
      if (!def.provider || !def.model) continue;
      if (next.routing.profiles[def.model]) continue;
      const name = def.provider;
      const provider = next.providers.find(
        (p) => p.name === name || p.id === providerIdFromName(name),
      );
      if (!provider) continue;
      const model =
        defaultModel && provider.models.includes(defaultModel)
          ? defaultModel
          : provider.models[0];
      if (!model) continue;
      next.routing.profiles[def.model] = {
        providerId: provider.id,
        model,
        modelParams: definitionModelParams(def),
      };
      changed = true;
    }
    if (!changed) return false;
    await this.commit(next);
    return true;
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
        !f.chats.length ||
        (f.receiveMode === "webhook" && !f.verificationToken))
    )
      throw new SettingsError(
        "Feishu requires app credentials and allowed chat IDs; Webhook mode also requires a verification token",
      );
    if (w.enabled && (!w.secret || !w.callbackUrl || !w.outboundSecret))
      throw new SettingsError(
        "Webhook requires inbound secret, callback URL and outbound secret",
      );
  }
  resolve(owner: "router" | "worker" | "watchdog", profile?: string): LlmConfig {
    const route =
      owner === "router"
        ? this.state.routing.router
        : owner === "watchdog"
          ? this.state.routing.watchdog ?? this.state.routing.router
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
  redact(message: string): string {
    let result = message;
    const secrets = [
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
    for (const secret of secrets
      .filter(Boolean)
      .sort((a, b) => b.length - a.length))
      result = result.split(secret).join("[REDACTED]");
    return result;
  }
  private commit(next: Settings): Promise<void> {
    next.revision = this.state.revision + 1;
    this.state = next;
    const persisted = structuredClone(next);
    this.writes = this.writes
      .catch(() => undefined)
      .then(() => this.repo.upsert(persisted, new Date().toISOString()));
    return this.writes;
  }
}
