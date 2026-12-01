import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { SettingsStore } from "../src/settings/store.js";
import type { Store } from "../src/storage/index.js";
import {
  temporaryApp,
  temporaryStore as temporaryDbStore,
  httpServer,
  jsonBody,
} from "./helpers/harness.js";

async function settingsRow(store: Store) {
  const row = await store.settings.get();
  assert.ok(row, "settings row not found");
  return JSON.parse(row.data);
}

async function temporarySettings(t: {
  after(fn: () => void | Promise<void>): void;
}) {
  const h = await temporaryDbStore();
  t.after(() => h.close());
  const settings = await SettingsStore.open(h.store, null);
  return { ...h, settings };
}

describe("runtime model configuration", () => {
  it("tests saved adapter credentials while disabled, refreshes rotated credentials and reports safe platform codes", async () => {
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
  it("saves keys atomically without disclosing them, preserves blank keys, validates references and reloads routes", async () => {
    const h = await temporaryApp();
    await h.api.start();
    const request = (path: string, body?: unknown, method = "PUT") =>
      fetch(h.api.url + path, {
        method,
        headers: { "Content-Type": "application/json" },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
    try {
      const provider = {
        id: "local",
        name: "Local gateway",
        protocol: "openai-compatible",
        baseUrl: "http://127.0.0.1:9999/v1",
        apiKey: "sensitive-provider-key",
        models: ["local-small", "local-large"],
        maxTokens: 512,
      };
      const saved = await request("/api/settings/providers", provider);
      assert.equal(saved.status, 200);
      const view = await saved.text();
      assert.ok(!view.includes(provider.apiKey));
      assert.ok(view.includes("apiKeyConfigured"));
      const persisted = await settingsRow(h.app.store);
      assert.equal(persisted.providers[0].apiKey, provider.apiKey);
      await request("/api/settings/providers", {
        ...provider,
        apiKey: "",
        name: "Updated",
      });
      assert.equal(h.app.settings.provider("local").apiKey, provider.apiKey);
      const routing = {
        router: { providerId: "local", model: "local-small" },
        worker: { providerId: "local", model: "local-large" },
        profiles: {
          "worker-fast": { providerId: "local", model: "local-small" },
        },
      };
      assert.equal(
        (await request("/api/settings/routing", routing)).status,
        200,
      );
      assert.equal(
        (await request("/api/settings/providers/local", undefined, "DELETE"))
          .status,
        409,
      );
      const reloaded = await SettingsStore.open(h.app.store, null);
      assert.equal(
        reloaded.resolve("worker", "worker-fast").workerModel,
        "local-small",
      );
      assert.equal(
        reloaded.resolve("worker", "unknown").workerModel,
        "local-large",
      );
      const invalid = await request("/api/settings/providers", {
        ...provider,
        baseUrl: "file:///etc/passwd",
      });
      assert.equal(invalid.status, 400);
      const badOrigin = await fetch(h.api.url + "/api/settings/providers", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://untrusted.example",
        },
        body: JSON.stringify(provider),
      });
      assert.equal(badOrigin.status, 403);
      await badOrigin.text();
      const malformedOrigin = await fetch(h.api.url + "/api/settings/providers", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Origin: "not-a-url",
        },
        body: JSON.stringify(provider),
      });
      assert.equal(malformedOrigin.status, 403);
      await malformedOrigin.text();
      h.app.config.console.admin_token = "admin-test";
      assert.equal((await fetch(h.api.url + "/api/settings")).status, 401);
      const authorized = await fetch(h.api.url + "/api/settings", {
        headers: { Authorization: "Bearer admin-test" },
      });
      assert.equal(authorized.status, 200);
      assert.ok(!(await authorized.text()).includes(provider.apiKey));
      assert.equal((await settingsRow(h.app.store)).providers[0].apiKey, provider.apiKey);
    } finally {
      await h.close();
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

describe("connections seeded from config", () => {
  const githubConfig = {
    enabled: true,
    token: "config-token",
    webhookSecret: "config-webhook-secret",
    repos: ["owner/repo"],
    actors: ["alice"],
  };
  const feishuConfig = {
    enabled: false,
    appId: "cli_a1b2c3d4e5f6a7b8",
    appSecret: "config-app-secret",
    chats: ["oc_chat"],
  };

  it("fills unconfigured adapters, persists to database and stays idempotent", async (t) => {
    const h = await temporarySettings(t);
    assert.equal(
      await h.settings.seedConnections({ github: githubConfig, feishu: feishuConfig }),
      true,
    );
    assert.equal(h.settings.adapters.github.token, "config-token");
    assert.equal(h.settings.adapters.feishu.appId, "cli_a1b2c3d4e5f6a7b8");
    const persisted = await settingsRow(h.store);
    assert.equal(persisted.adapters.github.token, "config-token");
    assert.equal(persisted.adapters.feishu.appSecret, "config-app-secret");

    const before = persisted.revision;
    assert.equal(
      await h.settings.seedConnections({ github: githubConfig, feishu: feishuConfig }),
      false,
    );
    assert.equal((await settingsRow(h.store)).revision, before);
  });

  it("never overwrites a console-configured adapter but seeds the remaining ones", async (t) => {
    const h = await temporarySettings(t);
    await h.settings.saveAdapter("github", {
      token: "console-token",
      webhookSecret: "console-webhook-secret",
      repos: ["console/repo"],
      actors: ["bob"],
    });
    const before = (await settingsRow(h.store)).revision;
    assert.equal(
      await h.settings.seedConnections({
        github: { ...githubConfig, token: "config-token" },
        feishu: feishuConfig,
      }),
      true,
    );
    assert.equal(h.settings.adapters.github.token, "console-token");
    assert.deepEqual(h.settings.adapters.github.repos, ["console/repo"]);
    assert.equal(h.settings.adapters.feishu.appId, "cli_a1b2c3d4e5f6a7b8");
    assert.equal((await settingsRow(h.store)).revision, before + 1);
  });

  it("rejects an invalid seeded adapter without writing settings", async (t) => {
    const h = await temporarySettings(t);
    await assert.rejects(
      () => h.settings.seedConnections({ webhook: { enabled: true } }),
      {
        message: "Webhook requires inbound secret, callback URL and outbound secret",
      },
    );
    assert.equal(await h.store.settings.get(), null);
  });

  it("applies config connections when the app is constructed", async (t) => {
    const h = await temporaryApp(undefined, (config) => {
      Object.assign(config, {
        connections: { github: githubConfig, feishu: feishuConfig },
      });
    });
    t.after(() => h.close());
    assert.equal(h.app.settings.adapters.github.enabled, true);
    assert.equal(h.app.settings.adapters.github.token, "config-token");
    assert.equal(h.app.settings.adapters.feishu.appId, "cli_a1b2c3d4e5f6a7b8");
    const persisted = await settingsRow(h.app.store);
    assert.equal(persisted.adapters.github.token, "config-token");
  });
});

describe("models seeded from config", () => {
  const provider = {
    id: "config-provider",
    name: "Config provider",
    baseUrl: "http://127.0.0.1:9999/v1",
    apiKey: "config-key",
    models: ["router-model", "watchdog-model", "worker-model"],
    contextWindow: 64000,
    temperature: 0.4,
    topP: 0.9,
    samplingParams: { top_k: 20 },
  };
  const seed = {
    providers: [provider],
    routing: {
      router: { providerId: provider.id, model: "router-model" },
      worker: { providerId: provider.id, model: "worker-model" },
      watchdog: { providerId: provider.id, model: "watchdog-model" },
    },
  };

  it("fills unconfigured providers and routes and stays idempotent", async (t) => {
    const h = await temporarySettings(t);
    assert.equal(await h.settings.seedModels(seed), true);
    assert.deepEqual(h.settings.routing.watchdog, seed.routing.watchdog);
    assert.equal(h.settings.resolve("watchdog").routerModel, "watchdog-model");
    assert.equal(h.settings.resolve("router").routerModel, "router-model");
    assert.equal(h.settings.resolve("worker").workerModel, "worker-model");
    const resolved = h.settings.resolve("router");
    assert.equal(resolved.contextWindow, 64000);
    assert.equal(resolved.temperature, 0.4);
    assert.equal(resolved.topP, 0.9);
    assert.deepEqual(resolved.samplingParams, { top_k: 20 });
    assert.equal(h.settings.snapshot().providers[0].apiKeyConfigured, true);
    assert.ok(!JSON.stringify(h.settings.snapshot()).includes("config-key"));

    const persisted = await settingsRow(h.store);
    assert.equal(persisted.providers[0].apiKey, "config-key");
    const revision = persisted.revision;
    assert.equal(await h.settings.seedModels(seed), false);
    assert.equal((await settingsRow(h.store)).revision, revision);
  });

  it("falls back to the Router route when Watchdog is unset", async (t) => {
    const h = await temporarySettings(t);
    await h.settings.seedModels({
      providers: [provider],
      routing: {
        router: seed.routing.router,
        worker: seed.routing.worker,
      },
    });
    assert.equal(h.settings.routing.watchdog, null);
    assert.equal(h.settings.resolve("watchdog").routerModel, "router-model");
  });

  it("never overwrites console settings but fills missing routes", async (t) => {
    const h = await temporarySettings(t);
    await h.settings.saveProvider({
      ...provider,
      name: "Console provider",
      apiKey: "console-key",
    });
    await h.settings.saveRouting({
      router: { providerId: provider.id, model: "console-router" },
      worker: { providerId: provider.id, model: "console-worker" },
      watchdog: null,
      profiles: {},
    });
    const revision = (await settingsRow(h.store)).revision;
    assert.equal(await h.settings.seedModels(seed), true);
    assert.equal(h.settings.provider(provider.id).name, "Console provider");
    assert.equal(h.settings.resolve("router").routerModel, "console-router");
    assert.equal(h.settings.resolve("worker").workerModel, "console-worker");
    assert.equal(h.settings.resolve("watchdog").routerModel, "watchdog-model");
    assert.equal((await settingsRow(h.store)).revision, revision + 1);
  });

  it("preserves the Watchdog route when an older client saves routing", async (t) => {
    const h = await temporarySettings(t);
    await h.settings.seedModels(seed);
    await h.settings.saveRouting({
      router: seed.routing.router,
      worker: { providerId: provider.id, model: "new-worker" },
      profiles: {},
    });
    assert.deepEqual(h.settings.routing.watchdog, seed.routing.watchdog);
    assert.equal(h.settings.resolve("watchdog").routerModel, "watchdog-model");
  });

  it("preserves model params when an older client saves a provider", async (t) => {
    const h = await temporarySettings(t);
    await h.settings.seedModels(seed);
    await h.settings.saveProvider({
      id: provider.id,
      name: "Renamed",
      baseUrl: provider.baseUrl,
      apiKey: "",
      models: provider.models,
    });
    const saved = h.settings.provider(provider.id);
    assert.equal(saved.name, "Renamed");
    assert.equal(saved.temperature, 0.4);
    assert.equal(saved.topP, 0.9);
    assert.deepEqual(saved.samplingParams, { top_k: 20 });
  });

  it("rejects a seeded route referencing an unknown provider", async (t) => {
    const h = await temporarySettings(t);
    await assert.rejects(
      () =>
        h.settings.seedModels({
          routing: { router: { providerId: "missing", model: "model" } },
        }),
      /Provider not found for router model route/,
    );
    assert.equal(await h.store.settings.get(), null);
  });

  it("applies config models when the app is constructed", async (t) => {
    const h = await temporaryApp(undefined, (config) => {
      Object.assign(config, {
        providers: [{ ...provider, id: undefined }],
        router: {
          instructions: "",
          provider: provider.name,
          model: "router-model",
        },
        watchdog: { provider: provider.id, model: "watchdog-model" },
        worker: { model: "worker-model" },
      });
    });
    t.after(() => h.close());
    assert.equal(h.app.settings.resolve("router").routerModel, "router-model");
    assert.equal(h.app.settings.resolve("watchdog").routerModel, "watchdog-model");
    assert.equal(h.app.settings.resolve("worker").workerModel, "worker-model");
    const persisted = await settingsRow(h.app.store);
    assert.equal(persisted.providers[0].apiKey, "config-key");
  });

  it("initializes worker profiles from definitions with provider and model params", async (t) => {
    const h = await temporarySettings(t);
    await h.settings.seedModels(seed);
    const definitions = [
      {
        id: "worker",
        description: "",
        systemPrompt: "do work",
        model: "worker-strong",
        provider: provider.name,
        tools: [],
        skills: [],
        maxTokens: 4096,
        samplingParams: { repetition_penalty: 1.05 },
      },
      {
        id: "unknown",
        description: "",
        systemPrompt: "do work",
        model: "worker-fast",
        provider: "missing-provider",
        tools: [],
        skills: [],
      },
    ];
    assert.equal(
      await h.settings.seedDefinitionModels(definitions, "worker-model"),
      true,
    );
    assert.deepEqual(h.settings.routing.profiles["worker-strong"], {
      providerId: provider.id,
      model: "worker-model",
      modelParams: {
        maxTokens: 4096,
        samplingParams: { repetition_penalty: 1.05 },
      },
    });
    assert.equal(h.settings.routing.profiles["worker-fast"], undefined);
    const resolved = h.settings.resolve("worker", "worker-strong");
    assert.equal(resolved.maxTokens, 4096);
    assert.equal(resolved.temperature, 0.4);
    assert.deepEqual(resolved.samplingParams, {
      top_k: 20,
      repetition_penalty: 1.05,
    });
    assert.equal(
      await h.settings.seedDefinitionModels(definitions, "worker-model"),
      false,
    );

    await h.settings.saveRouting({
      router: seed.routing.router,
      worker: seed.routing.worker,
      watchdog: seed.routing.watchdog,
      profiles: {
        "worker-strong": { providerId: provider.id, model: "new-model" },
      },
    });
    assert.equal(
      h.settings.resolve("worker", "worker-strong").workerModel,
      "new-model",
    );
    assert.deepEqual(
      h.settings.routing.profiles["worker-strong"].modelParams,
      { maxTokens: 4096, samplingParams: { repetition_penalty: 1.05 } },
    );
  });
});
