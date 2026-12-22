import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { ProviderSchema, SettingsStore } from "../src/settings/store.js";
import { loadConfig, type AppConfig } from "../src/config.js";
import {
  temporaryApp,
  temporaryStore,
  httpServer,
  jsonBody,
} from "./helpers/harness.js";

function config(configure?: (c: AppConfig) => void): AppConfig {
  const value = loadConfig(resolve("config.example.yaml"));
  configure?.(value);
  return value;
}

const provider = {
  name: "Config provider",
  protocol: "openai-compatible" as const,
  baseUrl: "http://127.0.0.1:9999/v1",
  apiKey: "config-key",
  models: ["router-model", "watchdog-model", "worker-model"],
  maxTokens: 8192,
  contextWindow: 64000,
  temperature: 0.4,
  topP: 0.9,
  samplingParams: { top_k: 20 },
};

function withModels(c: AppConfig) {
  c.providers = [{ ...provider }];
  c.router.provider = provider.name;
  c.router.model = "router-model";
  c.worker.provider = provider.name;
  c.worker.model = "worker-model";
  c.watchdog.provider = provider.name;
  c.watchdog.model = "watchdog-model";
}

describe("runtime settings from config.yaml", () => {
  it("builds providers and role routes directly from config", async () => {
    const settings = await SettingsStore.open(config(withModels));
    assert.equal(settings.resolve("router").routerModel, "router-model");
    assert.equal(settings.resolve("watchdog").routerModel, "watchdog-model");
    assert.equal(settings.resolve("worker").workerModel, "worker-model");
    const resolved = settings.resolve("router");
    assert.equal(resolved.contextWindow, 64000);
    assert.equal(resolved.temperature, 0.4);
    assert.equal(resolved.topP, 0.9);
    assert.deepEqual(resolved.samplingParams, { top_k: 20 });
    assert.equal(settings.snapshot().providers[0]?.apiKeyConfigured, true);
    assert.ok(!JSON.stringify(settings.snapshot()).includes("config-key"));
    assert.equal(settings.routing.watchdog?.model, "watchdog-model");
  });

  it("falls back to the Router route when Watchdog is unset", async () => {
    const settings = await SettingsStore.open(
      config((c) => {
        withModels(c);
        c.watchdog.provider = undefined;
        c.watchdog.model = undefined;
      }),
    );
    assert.equal(settings.routing.watchdog, null);
    assert.equal(settings.resolve("watchdog").routerModel, "router-model");
  });

  it("rejects a route referencing an unknown provider", async () => {
    await assert.rejects(
      () =>
        SettingsStore.open(
          config((c) => {
            c.router.provider = "missing";
            c.router.model = "model";
          }),
        ),
      /Provider not found for router model route/,
    );
  });

  it("applies config connections without a database round trip", async () => {
    const settings = await SettingsStore.open(
      config((c) => {
        c.connections = {
          github: {
            enabled: true,
            apiBaseUrl: "https://api.github.com",
            token: "config-token",
            webhookSecret: "config-webhook-secret",
            repos: ["owner/repo"],
            actors: ["alice"],
            botLogin: "",
            mention: "@opensuperagent",
          },
          feishu: {
            enabled: false,
            receiveMode: "websocket",
            apiBaseUrl: "https://open.feishu.cn/open-apis",
            appId: "cli_a1b2c3d4e5f6a7b8",
            appSecret: "config-app-secret",
            verificationToken: "",
            encryptKey: "",
            chats: ["oc_chat"],
            actors: [],
            botOpenId: "",
          },
          webhook: {
            enabled: false,
            secret: "",
            callbackUrl: "",
            outboundSecret: "",
            actors: [],
          },
        };
      }),
    );
    assert.equal(settings.adapters.github.enabled, true);
    assert.equal(settings.adapters.github.token, "config-token");
    assert.equal(settings.adapters.feishu.appId, "cli_a1b2c3d4e5f6a7b8");
    assert.deepEqual(settings.adapters.feishu.chats, ["oc_chat"]);
  });

  it("applies config models when the app is constructed", async (t) => {
    const h = await temporaryApp(undefined, withModels);
    t.after(() => h.close());
    assert.equal(h.app.settings.resolve("router").routerModel, "router-model");
    assert.equal(h.app.settings.resolve("watchdog").routerModel, "watchdog-model");
    assert.equal(h.app.settings.resolve("worker").workerModel, "worker-model");
    assert.equal(h.app.settings.ready, true);
  });
});

describe("database-backed settings overrides", () => {
  it("restores adapters from the database and keeps secrets out of snapshots", async (t) => {
    const h = await temporaryStore();
    t.after(() => h.close());
    const first = await SettingsStore.open(h.config, h.store.settings);
    await first.saveAdapter("feishu", {
      enabled: true,
      receiveMode: "websocket",
      appId: "cli_a1b2c3d4e5f6a7b8",
      appSecret: "persisted-secret",
      chats: ["oc_persisted"],
      actors: [],
      botOpenId: "",
    });
    const second = await SettingsStore.open(h.config, h.store.settings);
    assert.equal(second.adapters.feishu.appSecret, "persisted-secret");
    assert.deepEqual(second.adapters.feishu.chats, ["oc_persisted"]);
    const snapshot = second.snapshot() as {
      adapters: Record<string, Record<string, unknown>>;
    };
    assert.equal(snapshot.adapters.feishu?.appSecretConfigured, true);
    assert.ok(!JSON.stringify(snapshot).includes("persisted-secret"));
  });

  it("keeps config providers and routing while overriding adapters", async (t) => {
    const h = await temporaryStore((c) => withModels(c));
    t.after(() => h.close());
    const first = await SettingsStore.open(h.config, h.store.settings);
    await first.saveAdapter("webhook", {
      enabled: true,
      secret: "inbound-secret",
      callbackUrl: "https://example.com/hooks/osa",
      outboundSecret: "outbound-secret",
      actors: [],
    });
    const second = await SettingsStore.open(h.config, h.store.settings);
    assert.equal(second.resolve("router").routerModel, "router-model");
    assert.equal(second.adapters.webhook.secret, "inbound-secret");
  });
});

describe("read-only settings API", () => {
  it("redacts provider and adapter secrets in the snapshot", async (t) => {
    const h = await temporaryApp();
    await h.api.start();
    t.after(() => h.close());
    await h.app.settings.saveProvider({
      id: "local",
      name: "Local gateway",
      protocol: "openai-compatible",
      baseUrl: "http://127.0.0.1:9999/v1",
      apiKey: "sensitive-provider-key",
      models: ["local-small"],
      maxTokens: 512,
    });
    await h.app.settings.saveAdapter("github", {
      token: "github-secret",
      webhookSecret: "github-webhook-secret",
      repos: ["owner/test"],
      actors: ["alice"],
    });
    const response = await fetch(h.api.url + "/api/settings");
    assert.equal(response.status, 200);
    const text = await response.text();
    assert.ok(!text.includes("sensitive-provider-key"));
    assert.ok(!text.includes("github-secret"));
    assert.equal(
      h.app.settings.redact("provider key sensitive-provider-key").includes("sensitive-provider-key"),
      false,
    );
    assert.match(h.app.settings.redact("token github-secret"), /\[REDACTED\]/);
    assert.ok(text.includes("apiKeyConfigured"));
    assert.ok(text.includes("tokenConfigured"));
  });

  it("rejects writes to providers, routing and adapters", async (t) => {
    const h = await temporaryApp();
    await h.api.start();
    t.after(() => h.close());
    const request = (path: string, method: string, body?: unknown) =>
      fetch(h.api.url + path, {
        method,
        headers: { "Content-Type": "application/json" },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
    const writes = [
      request("/api/settings/providers", "PUT", {
        id: "local",
        name: "Local",
        baseUrl: "http://127.0.0.1:9999/v1",
        models: ["m"],
      }),
      request("/api/settings/routing", "PUT", {
        router: { providerId: "local", model: "m" },
        worker: { providerId: "local", model: "m" },
        profiles: {},
      }),
      request("/api/settings/adapters/github", "PUT", { token: "x" }),
      request("/api/settings/providers/local", "DELETE"),
    ];
    for (const response of await Promise.all(writes)) {
      assert.equal(response.status, 405);
      assert.match(
        await response.text(),
        /Configuration is read-only. Edit backend\/config.yaml/,
      );
    }
  });

  it("requires the admin token for settings reads", async (t) => {
    const h = await temporaryApp();
    await h.api.start();
    t.after(() => h.close());
    h.app.config.console.admin_token = "admin-test";
    assert.equal((await fetch(h.api.url + "/api/settings")).status, 401);
    const authorized = await fetch(h.api.url + "/api/settings", {
      headers: { Authorization: "Bearer admin-test" },
    });
    assert.equal(authorized.status, 200);
  });
});

describe("provider and adapter diagnostics", () => {
  it("tests saved adapter credentials while disabled and reports safe platform codes", async () => {
    const appIds: string[] = [];
    const remote = await httpServer(async (req, res) => {
      res.setHeader("Content-Type", "application/json");
      if (req.url?.includes("tenant_access_token")) {
        const body = await jsonBody(req);
        appIds.push(body.app_id);
        res.end(
          JSON.stringify(
            body.app_id === "denied"
              ? {
                  code: 21001,
                  msg: "Do not disclose sensitive-platform-detail",
                }
              : {
                  code: 0,
                  tenant_access_token: `secret-token-${body.app_id}`,
                  expire: 7200,
                },
          ),
        );
      } else if (req.url?.includes("/chats")) {
        res.end(
          JSON.stringify({
            code: 0,
            data: {
              items: [{ chat_id: "oc_test", name: "Integration test" }],
              has_more: false,
            },
          }),
        );
      } else res.end(JSON.stringify({ full_name: "owner/test" }));
    });
    const h = await temporaryApp();
    await h.api.start();
    const probe = (name: string) =>
      fetch(`${h.api.url}/api/settings/adapters/${name}/test`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
    try {
      await h.app.settings.saveAdapter("github", {
        token: "github-secret",
        repos: ["owner/test"],
        apiBaseUrl: remote.url,
      });
      assert.equal((await probe("github")).status, 200);
      for (const appId of ["one", "two", "denied"]) {
        await h.app.settings.saveAdapter("feishu", {
          appId,
          appSecret: "feishu-secret",
          apiBaseUrl: remote.url,
        });
        const response = await probe("feishu");
        const text = await response.text();
        assert.ok(
          !/secret-token|feishu-secret|sensitive-platform-detail/.test(text),
        );
        if (appId === "denied") {
          assert.equal(response.status, 400);
          assert.ok(text.includes("21001"));
        } else {
          assert.equal(response.status, 200);
          assert.deepEqual(JSON.parse(text).chats, [
            { id: "oc_test", name: "Integration test" },
          ]);
          await probe("feishu");
        }
      }
      assert.deepEqual(appIds, ["one", "two", "denied"]);
    } finally {
      await h.close();
      await remote.close();
    }
  });

  it("discovers models and performs real HTTP model tests for both supported protocols", async () => {
    const requests: any[] = [];
    const remote = await httpServer(async (req, res) => {
      const body = await jsonBody(req);
      requests.push({
        path: req.url,
        body,
        authorization: req.headers.authorization,
        key: req.headers["x-api-key"],
      });
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify(
          req.url === "/v1/models"
            ? { data: [{ id: "model-a" }, { id: "model-b" }] }
            : req.url === "/v1/messages"
              ? {
                  content: [{ type: "text", text: "OK" }],
                  stop_reason: "end_turn",
                  usage: { input_tokens: 2, output_tokens: 1 },
                }
              : {
                  choices: [
                    {
                      message: { role: "assistant", content: "OK" },
                      finish_reason: "stop",
                    },
                  ],
                },
        ),
      );
    });
    const h = await temporaryApp();
    await h.api.start();
    try {
      for (const protocol of ["openai-compatible", "anthropic"] as const) {
        await h.app.settings.saveProvider({
          id: protocol,
          name: protocol,
          protocol,
          baseUrl: remote.url + "/v1",
          apiKey: "model-secret",
          models: ["model-a"],
        });
        for (const action of ["models", "test"]) {
          const response = await fetch(
            `${h.api.url}/api/settings/providers/${protocol}/${action}`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ model: "model-a" }),
            },
          );
          assert.equal(response.status, 200);
          const result = (await response.json()) as any;
          if (action === "models")
            assert.deepEqual(result.models, ["model-a", "model-b"]);
          else assert.equal(result.ok, true);
        }
      }
      assert.equal(
        requests.find((r) => r.path === "/v1/messages").key,
        "model-secret",
      );
      assert.equal(
        requests.find((r) => r.path === "/v1/chat/completions").authorization,
        "Bearer model-secret",
      );
    } finally {
      await h.close();
      await remote.close();
    }
  });
});

describe("worker definitions resolve models directly", () => {
  const definition = {
    id: "plan",
    description: "",
    systemPrompt: "do work",
    model: "worker-model",
    provider: provider.name,
    tools: [],
    skills: [],
    maxTokens: 4096,
  };

  it("uses the definition provider and model", async () => {
    const settings = await SettingsStore.open(config(withModels));
    assert.deepEqual(settings.routing.profiles, {});
    const resolved = settings.resolveDefinition(definition);
    assert.equal(resolved.provider, "config-provider");
    assert.equal(resolved.workerModel, "worker-model");
    assert.equal(resolved.maxTokens, 4096);
    assert.equal(resolved.temperature, 0.4);
  });

  it("falls back to the default worker route for an unknown provider", async () => {
    const settings = await SettingsStore.open(config(withModels));
    const resolved = settings.resolveDefinition({
      ...definition,
      provider: "missing-provider",
    });
    assert.equal(resolved.provider, "config-provider");
    assert.equal(resolved.workerModel, "worker-model");
  });

  it("keeps legacy profiles as a compatibility fallback", async () => {
    const settings = await SettingsStore.open(config(withModels));
    await settings.saveRouting({
      router: { providerId: "config-provider", model: "router-model" },
      worker: { providerId: "config-provider", model: "worker-model" },
      watchdog: null,
      profiles: {
        "worker-strong": {
          providerId: "config-provider",
          model: "legacy-worker",
        },
      },
    });
    const resolved = settings.resolveDefinition({
      ...definition,
      model: "worker-strong",
    });
    assert.equal(resolved.workerModel, "legacy-worker");
  });
});

describe("provider token defaults", () => {
  it("defaults maxTokens to 32768 when not configured", () => {
    const parsed = ProviderSchema.parse({
      id: "default-max",
      name: "Default max",
      baseUrl: "http://127.0.0.1:9999/v1",
      models: ["m"],
    });
    assert.equal(parsed.maxTokens, 32_768);
  });
});
