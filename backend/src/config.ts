import { readFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import {
  AdaptersSchema,
  ModelParamsSchema,
  ProviderSchema,
  providerIdFromName,
  type ModelParams,
  type ModelSelection,
  type Provider,
} from "./settings/store.js";
import { expandEnvReferences, splitEnvList } from "./env.js";
import { McpServersSchema } from "./mcp/schema.js";
import { loadTeams } from "./team/index.js";
import type { TeamSpec, WorkerDefinitionSpec } from "./types.js";
export type { ModelParams } from "./settings/store.js";

export const DEFAULT_DATA_ROOT = "~/.opensuperagent";
/** Backend package root; relative `teams_dir` paths resolve against it. */
export const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Per-Run model-call budget. Watchdog shares the Router budget. */
export const DEFAULT_ROUTER_MAX_CALLS = 16;
export const DEFAULT_WORKER_MAX_CALLS = 40;
export type AgentOwner = "router" | "worker" | "watchdog";

/**
 * Per-result tool output governance (truncation + read dedupe). See
 * tool-result-governor.ts; values below mirror DEFAULT_TOOL_RESULT_LIMITS.
 */
export const ToolResultLimitsSchema = z.object({
  /** Max characters of a single tool result kept in the model context. */
  maxResultChars: z.number().int().min(1000).max(200_000).default(12_000),
  /** Fraction of the budget kept from the head of an over-long result. */
  headRatio: z.number().min(0.1).max(0.9).default(0.6),
  /** Fraction of the budget kept from the tail of an over-long result. */
  tailRatio: z.number().min(0).max(0.5).default(0.2),
  /** Cache identical read-like calls within a Run and return the cached text. */
  dedupeEnabled: z.boolean().default(true),
  /** Max cached read results per Run (LRU). */
  dedupeCacheSize: z.number().int().min(1).max(256).default(32),
}).prefault({});
export type ToolResultLimitsConfig = z.infer<typeof ToolResultLimitsSchema>;

/**
 * Runtime context governance. Limits are probed from the model when available;
 * these values tune estimation, compaction and overflow handling.
 */
export const ContextLimitsSchema = z.object({
  /** Probe GET /models for real contextWindow/maxTokens at session creation. */
  probeEnabled: z.boolean().default(true),
  /** How long a successful probe is cached (ms). */
  probeCacheTtlMs: z.number().int().positive().default(3_600_000),
  /** Estimated tokens per character of prompt text (heuristic, not tokenization). */
  tokensPerChar: z.number().min(0.05).max(4).default(0.35),
  /** Ratio of estimated-used/contextWindow that triggers compaction. */
  compactionThresholdRatio: z.number().min(0.1).max(1).default(0.8),
  /**
   * Deprecated: a response-length stop never blocks the Run now; the context is
   * compacted automatically and a warning is emitted. Kept for backward
   * compatibility with existing config files; the value is ignored.
   */
  onOverflow: z.enum(["error", "resume", "retry_trimmed"]).default("resume"),
  /** Reserved: rotate the SDK session after compaction (off by default). */
  sessionRotation: z.boolean().default(false),
  /** Per-result tool output truncation/dedupe policy (see ToolResultLimitsSchema). */
  toolResult: ToolResultLimitsSchema,
}).prefault({});
export type ContextLimitsConfig = z.infer<typeof ContextLimitsSchema>;

/** Price per million tokens for one model (or wildcard key). */
export const CostPricingEntrySchema = z.object({
  inputPerMillion: z.number().min(0),
  outputPerMillion: z.number().min(0),
});
export type CostPricingEntry = z.infer<typeof CostPricingEntrySchema>;

/** Optional pricing table used only by task cost analysis; never billed. */
export const CostPricingSchema = z.object({
  currency: z.string().min(1).default("USD"),
  /** Keys are `provider/model`, `provider/*`, or `*` (in increasing fallback order). */
  models: z.record(z.string().min(1), CostPricingEntrySchema).default({}),
}).prefault({});
export type CostPricingConfig = z.infer<typeof CostPricingSchema>;

/** Conservative defaults used when config is absent (e.g. test factories). */
export const DEFAULT_CONTEXT_LIMITS: ContextLimitsConfig = {
  probeEnabled: true,
  probeCacheTtlMs: 3_600_000,
  tokensPerChar: 0.35,
  compactionThresholdRatio: 0.8,
  onOverflow: "resume",
  sessionRotation: false,
  toolResult: {
    maxResultChars: 12_000,
    headRatio: 0.6,
    tailRatio: 0.2,
    dedupeEnabled: true,
    dedupeCacheSize: 32,
  },
};

export function defaultConfigDir(): string {
  return join(homedir(), ".opensuperagent");
}

/** Expand a leading `~` and make the path absolute relative to `base`. */
export function resolveDataRoot(p: string, base = process.cwd()): string {
  const expanded =
    p === "~"
      ? homedir()
      : p.startsWith("~/") || p.startsWith("~\\")
        ? join(homedir(), p.slice(2))
        : p;
  return resolve(base, expanded);
}

const SourceSchema = z.object({
  source: z.string(),
});

const RemoteSkillSchema = z.object({
  source: z.string().min(1),
  skills: z.array(z.string().min(1)).min(1),
  agent: z.string().min(1).optional(),
});

/** Config providers omit `id`; it is derived from `name` when seeding. */
const ConfigProviderSchema = ProviderSchema.omit({ id: true });
export type ConfigProvider = z.infer<typeof ConfigProviderSchema>;

/** Sampling fields available both on providers and on individual roles. */
export { ModelParamsSchema } from "./settings/store.js";

const ConfigSchema = z.object({
  instance: z
    .object({
      data_root: z.string().default(DEFAULT_DATA_ROOT),
      max_active_tasks: z.number().int().positive().default(2),
    })
    .prefault({}),
  database: z
    .object({
      provider: z.enum(["sqlite", "postgresql"]).default("sqlite"),
      url: z.string().optional(),
    })
    .prefault({}),
  models: z
    .object({
      // Legacy profile name retained for console fallback display.
      router: z.string().default("router-profile"),
    })
    .prefault({}),
  // Provider definitions used directly at runtime. `id` is derived from
  // `name`; model names in `models` are referenced by other sections.
  // Secret fields accept ${ENV_VAR} references expanded before validation.
  providers: z.array(ConfigProviderSchema).default([]),
  router: z
    .object({
      instructions: z.string().default(""),
      agent_type: z.enum(["pizza", "pi"]).optional(),
      // Provider name (or derived id) and a model it declares. When provider
      // is omitted the model is looked up across all providers.
      provider: z.string().optional(),
      model: z.string().optional(),
      // Role-level overrides merged over the provider's model parameters.
      model_params: ModelParamsSchema.prefault({}),
      // Internal per-Run model-call budget (not an API rate limit).
      max_calls: z.number().int().positive().default(DEFAULT_ROUTER_MAX_CALLS),
    })
    .default({
      instructions: "",
      model_params: {},
      max_calls: DEFAULT_ROUTER_MAX_CALLS,
    }),
  watchdog: z
    .object({
      agent_type: z.enum(["pizza", "pi"]).optional(),
      provider: z.string().optional(),
      model: z.string().optional(),
      model_params: ModelParamsSchema.prefault({}),
    })
    .prefault({}),
  // One-shot utility model (timing/cost analysis etc.); falls back to the Router
  // route when unset.
  analysis: z
    .object({
      provider: z.string().optional(),
      model: z.string().optional(),
      model_params: ModelParamsSchema.prefault({}),
    })
    .prefault({}),
  // Optional unit prices for task cost estimation; absent means tokens-only.
  cost_pricing: CostPricingSchema,
  worker: z
    .object({
      provider: z.string().optional(),
      model: z.string().optional(),
      model_params: ModelParamsSchema.prefault({}),
      // Internal per-Run model-call budget (not an API rate limit).
      max_calls: z.number().int().positive().default(DEFAULT_WORKER_MAX_CALLS),
    })
    .prefault({}),
  execution: z
    .object({
      exec_timeout_sec: z.number().int().positive().default(120),
      default_deadline_sec: z.number().int().positive().default(1800),
      // Deterministic auto re-dispatch of transient model transport failures
      // (e.g. malformed SSE JSON after model-level retries are exhausted).
      autoRetry: z
        .object({
          enabled: z.boolean().default(true),
          maxAttempts: z.number().int().nonnegative().default(1),
        })
        .prefault({}),
      sandbox: z
        .object({
          provider: z.literal("agentos").default("agentos"),
          failClosed: z.boolean().default(true),
          vmRoot: z.string().min(1).default("/home/agentos"),
          workspaceMount: z.string().min(1).default("/workspace"),
          skillsMount: z.string().min(1).default("/skills"),
          commandTimeoutMs: z.number().int().positive().default(120000),
          envAllowlist: z
            .array(z.string().min(1))
            .default(["PATH", "LANG", "LC_ALL", "TERM"]),
          // Reserved for non-mount backends; host-dir mounts persist writes directly.
          syncBackOnWrite: z.boolean().default(true),
        })
        .prefault({}),
    })
    .prefault({}),
  supervisor: z
    .object({
      agent_type: z.enum(["pizza", "pi"]).default("pizza"),
      max_turn_duration_sec: z.number().int().positive().default(1200),
      stall_after_sec: z.number().int().positive().default(1800),
      interval_sec: z.number().int().positive().default(60),
    })
    .prefault({}),
  console: z
    .object({
      listen: z.string().default("127.0.0.1:7420"),
      admin_token: z.string().optional(),
    })
    .prefault({}),
  logging: z
    .object({
      // Redaction is on by default; disabling it is only safe for local debug.
      redact: z.boolean().default(true),
    })
    .prefault({}),
  // Runtime context limits/probing/compaction policy (see ContextLimitsSchema).
  context_limits: ContextLimitsSchema,
  sources: z.array(SourceSchema).default([{ source: "console" }]),
  // Inbound channel settings used directly at runtime.
  connections: AdaptersSchema.optional(),
  // Global MCP server registry. Worker definitions reference these by name.
  // Secrets in env/headers accept ${ENV_VAR} references expanded below.
  mcpServers: McpServersSchema.default([]),
  // Team packs loaded by `init` / `serve`. Each sub-directory of teams_dir
  // may provide a team.yml (id, description, triage, workers) together with
  // definitions/ and skills/. Relative paths resolve against the backend
  // package directory; absolute paths are used as-is.
  teams_dir: z.string().min(1).default("teams"),
  // Populated from active team config files at loadConfig time; not read from YAML.
  teams: z.array(z.object({
    id: z.string().min(1),
    description: z.string().min(1),
    routingPrompt: z.string().min(1).optional(),
    triage: z.string().min(1),
    workers: z.array(z.string().min(1)).min(1),
    active: z.boolean().optional(),
    remoteSkills: z.array(RemoteSkillSchema).optional(),
    root: z.string().optional(),
  })).default([]),
  agent: z
    .object({
      // Legacy selector kept for compatibility; supervisor.agent_type is authoritative.
      engine: z
        .preprocess(
          (value) => (value === "auto" ? "pizza" : value),
          z.enum(["pizza", "pi"]),
        )
        .default("pizza"),
    })
    .prefault({}),
});

export type AppConfig = z.infer<typeof ConfigSchema>;
export type DatabaseConfig = AppConfig["database"];
export type SandboxConfig = AppConfig["execution"]["sandbox"];

/** Derive a stable runtime provider id from the configured display name. */
export const configProviderId = providerIdFromName;

/** Convert provider/model references into runtime routing selections. */
/** Role-level model parameter overrides (only explicitly set fields). */
export function roleModelParams(config: AppConfig): {
  router: ModelParams;
  watchdog: ModelParams;
  worker: ModelParams;
} {
  return {
    router: config.router.model_params,
    watchdog: config.watchdog.model_params,
    worker: config.worker.model_params,
  };
}

/**
 * Resolve the internal per-Run model-call budget; Watchdog uses Router's.
 * A worker definition may override the global worker budget for its own tasks.
 */
export function agentMaxCalls(
  config: AppConfig,
  owner: AgentOwner,
  definition?: WorkerDefinitionSpec,
): number {
  if (owner === "worker" && definition?.max_calls !== undefined)
    return definition.max_calls;
  return owner === "worker" ? config.worker.max_calls : config.router.max_calls;
}

export function modelSeedFromConfig(config: AppConfig): {
  providers: Provider[];
  routing: {
    router?: ModelSelection;
    worker?: ModelSelection;
    watchdog?: ModelSelection;
    analysis?: ModelSelection;
  };
} {
  const providers: Provider[] = config.providers.map((provider) => ({
    ...provider,
    id: configProviderId(provider.name),
  }));
  const selection = (
    providerRef: string | undefined,
    model: string | undefined,
  ): ModelSelection | undefined => {
    if (!model) return undefined;
    const provider = providerRef
      ? providers.find(
          (p) => p.name === providerRef || p.id === configProviderId(providerRef),
        )
      : providers.find((p) => p.models.includes(model));
    return provider ? { providerId: provider.id, model } : undefined;
  };
  return {
    providers,
    routing: {
      router: selection(config.router.provider, config.router.model),
      worker: selection(config.worker.provider, config.worker.model),
      watchdog: selection(config.watchdog.provider, config.watchdog.model),
      analysis: selection(config.analysis?.provider, config.analysis?.model),
    },
  };
}

/**
 * Config file discovery: explicit path, then env, then ./config.yaml
 * (project-local), then <defaultConfigDir>/config.yaml, else built-in defaults.
 * An explicit or env-selected path must exist; never fall back from it.
 */
export function discoverConfigPath(configPath?: string): string | undefined {
  const explicit = configPath ?? process.env.OPENSUPERAGENT_CONFIG;
  if (explicit !== undefined) {
    if (!existsSync(explicit)) {
      throw new Error(
        `Config not found: ${explicit}. Copy config.example.yaml to config.yaml.`,
      );
    }
    return explicit;
  }

  const local = resolve(process.cwd(), "config.yaml");
  if (existsSync(local)) return local;
  const global = join(defaultConfigDir(), "config.yaml");
  if (existsSync(global)) return global;
  return undefined;
}

export function loadConfig(configPath?: string): AppConfig {
  const path = discoverConfigPath(configPath);
  const raw = path ? parseYaml(readFileSync(path, "utf8")) : undefined;
  const rawConfig =
    raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  if (rawConfig.connections !== undefined) {
    rawConfig.connections = expandEnvReferences(
      rawConfig.connections,
      "connections",
    );
  }
  if (rawConfig.providers !== undefined) {
    const expanded = expandEnvReferences(rawConfig.providers, "providers");
    rawConfig.providers = Array.isArray(expanded)
      ? expanded.map((provider) => {
          if (
            !provider ||
            typeof provider !== "object" ||
            Array.isArray(provider) ||
            !("models" in provider)
          )
            return provider;
          return {
            ...provider,
            models: splitEnvList((provider as Record<string, unknown>).models),
          };
        })
      : expanded;
  }
  // MCP credentials and commands may contain ${ENV_VAR} references.
  if (rawConfig.mcpServers !== undefined) {
    rawConfig.mcpServers = expandEnvReferences(rawConfig.mcpServers, "mcpServers");
  }
  // Team directory path accepts ${ENV_VAR} / ${ENV_VAR:-fallback} references.
  if (rawConfig.teams_dir !== undefined) {
    rawConfig.teams_dir = expandEnvReferences(rawConfig.teams_dir, "teams_dir");
  }
  // Supervisor and role routes reference providers/models by name; expand their
  // env refs too, so configured routes can be resolved at runtime.
  for (const section of [
    "supervisor",
    "router",
    "watchdog",
    "worker",
    "analysis",
  ] as const) {
    if (rawConfig[section] !== undefined) {
      rawConfig[section] = expandEnvReferences(rawConfig[section], section);
    }
  }
  const parsed = ConfigSchema.parse(raw ?? {});

  // Legacy configs only had agent.engine. Honour it when no explicit
  // supervisor.agent_type is present, while keeping the new field authoritative.
  const rawSupervisor =
    rawConfig.supervisor && typeof rawConfig.supervisor === "object"
      ? (rawConfig.supervisor as Record<string, unknown>)
      : {};
  const rawAgent =
    rawConfig.agent && typeof rawConfig.agent === "object"
      ? (rawConfig.agent as Record<string, unknown>)
      : {};
  if (
    rawSupervisor.agent_type === undefined &&
    (rawAgent.engine === "pizza" || rawAgent.engine === "pi")
  )
    parsed.supervisor.agent_type = parsed.agent.engine;

  if (process.env.OPENSUPERAGENT_ADMIN_TOKEN) {
    parsed.console.admin_token = process.env.OPENSUPERAGENT_ADMIN_TOKEN;
  }
  if (process.env.OPENSUPERAGENT_DATA_ROOT) {
    parsed.instance.data_root = process.env.OPENSUPERAGENT_DATA_ROOT;
  }
  if (process.env.DATABASE_URL) {
    parsed.database.url = process.env.DATABASE_URL;
  }
  if (process.env.OPENSUPERAGENT_DB_PROVIDER) {
    const provider = process.env.OPENSUPERAGENT_DB_PROVIDER;
    if (provider !== "sqlite" && provider !== "postgresql") {
      throw new Error(
        `Invalid OPENSUPERAGENT_DB_PROVIDER: ${provider}. Expected sqlite or postgresql.`,
      );
    }
    parsed.database.provider = provider;
  }
  if (process.env.OPENSUPERAGENT_TEAMS_DIR) {
    parsed.teams_dir = process.env.OPENSUPERAGENT_TEAMS_DIR;
  }
  parsed.teams = loadTeams(resolve(PACKAGE_ROOT, parsed.teams_dir)) as TeamSpec[];

  // Relative data_root resolves against the config file's directory so a
  // config in ~/.opensuperagent never depends on the launch directory.
  parsed.instance.data_root = resolveDataRoot(
    parsed.instance.data_root,
    path ? dirname(path) : process.cwd(),
  );
  return parsed;
}

export function parseListen(listen: string): { host: string; port: number } {
  let host: string;
  let portStr: string;

  if (listen.startsWith("[")) {
    const closing = listen.indexOf("]");
    if (closing <= 1) throw new Error(`Invalid console.listen: ${listen}`);
    host = listen.slice(1, closing);
    const rest = listen.slice(closing + 1);
    if (!rest.startsWith(":") || rest.length === 1) {
      throw new Error(`Invalid console.listen: ${listen}`);
    }
    portStr = rest.slice(1);
  } else {
    const separator = listen.lastIndexOf(":");
    if (separator === -1) {
      host = "127.0.0.1";
      portStr = listen;
    } else {
      host = listen.slice(0, separator);
      portStr = listen.slice(separator + 1);
      if (host.includes(":")) throw new Error(`Invalid console.listen: ${listen}`);
    }
  }

  const port = Number(portStr);
  if (portStr === "" || !Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid console.listen: ${listen}`);
  }
  return { host, port };
}
