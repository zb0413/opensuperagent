import { it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_ROUTER_MAX_CALLS,
  DEFAULT_WORKER_MAX_CALLS,
  agentMaxCalls,
  loadConfig,
  modelSeedFromConfig,
  parseListen,
  roleModelParams,
} from "../src/config.js";

it("parses IPv4, hostnames and bare ports", () => {
  assert.deepEqual(parseListen("127.0.0.1:7420"), {
    host: "127.0.0.1",
    port: 7420,
  });
  assert.deepEqual(parseListen("localhost:7420"), {
    host: "localhost",
    port: 7420,
  });
  assert.deepEqual(parseListen("7420"), { host: "127.0.0.1", port: 7420 });
});

it("parses bracketed IPv6 hosts", () => {
  assert.deepEqual(parseListen("[::1]:7420"), { host: "::1", port: 7420 });
  assert.deepEqual(parseListen("[::]:0"), { host: "::", port: 0 });
});

it("rejects malformed listen values", () => {
  for (const value of [
    "",
    "[::1]",
    "[::1]:",
    "[]:7420",
    "localhost:not-a-port",
    "localhost:70000",
    "a:b:7420",
  ]) {
    assert.throws(() => parseListen(value), {
      message: `Invalid console.listen: ${value}`,
    });
  }
});

function configFile(yaml: string, cleanup: (fn: () => void) => void): string {
  const dir = mkdtempSync(join(tmpdir(), "osa-config-"));
  cleanup(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "config.yaml");
  writeFileSync(file, yaml);
  return file;
}

it("parses connections and expands environment references", (t) => {
  const names = ["OSA_TEST_APP_ID", "OSA_TEST_APP_SECRET", "OSA_TEST_CHAT"];
  const previous = new Map(names.map((name) => [name, process.env[name]]));
  process.env.OSA_TEST_APP_ID = "cli_a1b2c3d4e5f6a7b8";
  process.env.OSA_TEST_APP_SECRET = "resolved-secret";
  process.env.OSA_TEST_CHAT = "oc_resolved";
  t.after(() => {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  const file = configFile(
    [
      "connections:",
      "  feishu:",
      "    enabled: false",
      '    appId: "${OSA_TEST_APP_ID}"',
      '    appSecret: "${OSA_TEST_APP_SECRET}"',
      '    chats: ["${OSA_TEST_CHAT}"]',
      "",
    ].join("\n"),
    (fn) => t.after(fn),
  );
  const config = loadConfig(file);
  assert.equal(config.connections?.feishu.enabled, false);
  assert.equal(config.connections?.feishu.appId, "cli_a1b2c3d4e5f6a7b8");
  assert.equal(config.connections?.feishu.appSecret, "resolved-secret");
  assert.deepEqual(config.connections?.feishu.chats, ["oc_resolved"]);
  assert.equal(config.connections?.github.enabled, false);
  assert.equal(config.connections?.webhook.enabled, false);
  assert.ok(!JSON.stringify(config.connections).includes("${OSA_TEST_"));
});

it("reports a missing environment variable referenced by connections", (t) => {
  const name = "OSA_TEST_MISSING_SECRET";
  const previous = process.env[name];
  delete process.env[name];
  t.after(() => {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  });
  const file = configFile(
    [
      "connections:",
      "  github:",
      '    token: "${OSA_TEST_MISSING_SECRET}"',
      "",
    ].join("\n"),
    (fn) => t.after(fn),
  );
  assert.throws(() => loadConfig(file), {
    message: `Missing environment variable ${name} referenced at connections.github.token`,
  });
});

it("keeps configs without a connections section unchanged", (t) => {
  const file = configFile("works: [backend]\n", (fn) => t.after(fn));
  assert.equal(loadConfig(file).connections, undefined);
});

it("defaults teams_dir to teams and honors env overrides", (t) => {
  const file = configFile("", (fn) => t.after(fn));
  const name = "OPENSUPERAGENT_TEAMS_DIR";
  const previous = process.env[name];
  t.after(() => {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  });
  delete process.env[name];
  assert.equal(loadConfig(file).teams_dir, "teams");
  process.env[name] = "custom-teams";
  assert.equal(loadConfig(file).teams_dir, "custom-teams");
});

it("expands ${VAR:-fallback} with the fallback when the variable is unset or empty", (t) => {
  const name = "OSA_TEST_FALLBACK_TOKEN";
  const previous = process.env[name];
  delete process.env[name];
  t.after(() => {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  });
  const file = configFile(
    [
      "connections:",
      "  github:",
      `    token: "\${${name}:- default-token}"`,
      "",
    ].join("\n"),
    (fn) => t.after(fn),
  );
  assert.equal(loadConfig(file).connections?.github.token, "default-token");

  process.env[name] = "resolved-token";
  assert.equal(loadConfig(file).connections?.github.token, "resolved-token");

  process.env[name] = "";
  assert.equal(loadConfig(file).connections?.github.token, "default-token");
});

it("parses model providers with env expansion and per-role overrides", (t) => {
  const name = "OSA_TEST_MODEL_KEY";
  const previous = process.env[name];
  process.env[name] = "resolved-model-key";
  t.after(() => {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  });
  const file = configFile(
    [
      "providers:",
      "  - name: Probe",
      "    protocol: openai-compatible",
      "    baseUrl: http://127.0.0.1:9999/v1/",
      `    apiKey: "\${${name}}"`,
      "    models: [router-model, watchdog-model, worker-model]",
      "    maxTokens: 1024",
      "    contextWindow: 64000",
      "    temperature: 0.3",
      "    topP: 0.9",
      "    samplingParams:",
      "      top_k: 20",
      "      repetition_penalty: 1.05",
      "router:",
      "  agent_type: pi",
      "  provider: Probe",
      "  model: router-model",
      "  model_params:",
      "    temperature: 0.6",
      "    maxTokens: 2048",
      "    samplingParams: { top_k: 5 }",
      "watchdog:",
      "  agent_type: pi",
      "  model: watchdog-model",
      "worker:",
      "  provider: probe",
      "  model: worker-model",
      "  model_params:",
      "    topP: 0.7",
      "",
    ].join("\n"),
    (fn) => t.after(fn),
  );
  const config = loadConfig(file);
  assert.equal(config.models.router, "router-profile");
  assert.equal(config.providers.length, 1);
  assert.equal(config.providers[0].name, "Probe");
  assert.equal(config.providers[0].apiKey, "resolved-model-key");
  assert.equal(config.providers[0].baseUrl, "http://127.0.0.1:9999/v1");
  assert.equal(config.providers[0].maxTokens, 1024);
  assert.equal(config.providers[0].contextWindow, 64000);
  assert.equal(config.providers[0].temperature, 0.3);
  assert.equal(config.providers[0].topP, 0.9);
  assert.deepEqual(config.providers[0].samplingParams, {
    top_k: 20,
    repetition_penalty: 1.05,
  });
  assert.equal(config.router.agent_type, "pi");
  assert.equal(config.router.model, "router-model");
  assert.equal(config.watchdog.agent_type, "pi");
  assert.equal(config.router.provider, "Probe");
  assert.equal(config.watchdog.provider, undefined);
  assert.equal(config.worker.provider, "probe");
  assert.equal(config.watchdog.model, "watchdog-model");
  assert.equal(config.worker.model, "worker-model");
  assert.deepEqual(roleModelParams(config), {
    router: { temperature: 0.6, maxTokens: 2048, samplingParams: { top_k: 5 } },
    watchdog: {},
    worker: { topP: 0.7 },
  });
  assert.ok(!JSON.stringify(config).includes("${OSA_TEST_"));

  const seed = modelSeedFromConfig(config);
  assert.deepEqual(seed.providers[0], {
    id: "probe",
    name: "Probe",
    protocol: "openai-compatible",
    baseUrl: "http://127.0.0.1:9999/v1",
    apiKey: "resolved-model-key",
    models: ["router-model", "watchdog-model", "worker-model"],
    maxTokens: 1024,
    contextWindow: 64000,
    temperature: 0.3,
    topP: 0.9,
    samplingParams: { top_k: 20, repetition_penalty: 1.05 },
  });
  assert.deepEqual(seed.routing, {
    router: { providerId: "probe", model: "router-model" },
    worker: { providerId: "probe", model: "worker-model" },
    watchdog: { providerId: "probe", model: "watchdog-model" },
  });
});

it("splits comma-separated model lists from environment variables", (t) => {
  const name = "OSA_TEST_MODEL_LIST";
  const previous = process.env[name];
  process.env[name] = " router-model, watchdog-model ,worker-model ";
  t.after(() => {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  });
  const file = configFile(
    [
      "providers:",
      "  - name: Probe",
      "    baseUrl: http://127.0.0.1:9999/v1",
      `    models: ["\${${name}}"]`,
      "router:",
      "  model: router-model",
      "worker:",
      "  model: worker-model",
      "",
    ].join("\n"),
    (fn) => t.after(fn),
  );
  const config = loadConfig(file);
  const models = ["router-model", "watchdog-model", "worker-model"];
  assert.deepEqual(config.providers[0].models, models);
  const seed = modelSeedFromConfig(config);
  assert.deepEqual(seed.routing.router, {
    providerId: "probe",
    model: "router-model",
  });
  assert.deepEqual(seed.routing.worker, {
    providerId: "probe",
    model: "worker-model",
  });

  const scalarFile = configFile(
    [
      "providers:",
      "  - name: Scalar",
      "    baseUrl: http://127.0.0.1:9998/v1",
      `    models: "\${${name}}"`,
      "",
    ].join("\n"),
    (fn) => t.after(fn),
  );
  assert.deepEqual(loadConfig(scalarFile).providers[0].models, models);
});

it("reports a missing environment variable referenced by model providers", (t) => {
  const name = "OSA_TEST_MODEL_MISSING";
  const previous = process.env[name];
  delete process.env[name];
  t.after(() => {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  });
  const file = configFile(
    [
      "providers:",
      "  - name: Probe",
      "    baseUrl: http://127.0.0.1:9999/v1",
      `    apiKey: "\${${name}}"`,
      "",
    ].join("\n"),
    (fn) => t.after(fn),
  );
  assert.throws(() => loadConfig(file), {
    message: `Missing environment variable ${name} referenced at providers[0].apiKey`,
  });
});

it("expands environment references in role routes when seeding models", (t) => {
  const names = ["OSA_TEST_ROUTE_PROVIDER", "OSA_TEST_ROUTE_MODEL"];
  const previous = new Map(names.map((name) => [name, process.env[name]]));
  process.env.OSA_TEST_ROUTE_PROVIDER = "Probe";
  process.env.OSA_TEST_ROUTE_MODEL = "probe-model";
  t.after(() => {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  const file = configFile(
    [
      "providers:",
      '  - name: "${OSA_TEST_ROUTE_PROVIDER}"',
      "    protocol: openai-compatible",
      "    baseUrl: http://127.0.0.1:9999/v1",
      '    models: ["${OSA_TEST_ROUTE_MODEL}"]',
      "router:",
      '  provider: "${OSA_TEST_ROUTE_PROVIDER}"',
      '  model: "${OSA_TEST_ROUTE_MODEL}"',
      "watchdog:",
      '  provider: "${OSA_TEST_ROUTE_PROVIDER}"',
      '  model: "${OSA_TEST_ROUTE_MODEL}"',
      "worker:",
      '  provider: "${OSA_TEST_ROUTE_PROVIDER}"',
      '  model: "${OSA_TEST_ROUTE_MODEL}"',
      "",
    ].join("\n"),
    (fn) => t.after(fn),
  );
  const config = loadConfig(file);
  assert.equal(config.router.provider, "Probe");
  assert.equal(config.worker.model, "probe-model");
  assert.equal(config.watchdog.model, "probe-model");
  const seed = modelSeedFromConfig(config);
  assert.deepEqual(seed.routing, {
    router: { providerId: "probe", model: "probe-model" },
    worker: { providerId: "probe", model: "probe-model" },
    watchdog: { providerId: "probe", model: "probe-model" },
  });
});

it("resolves routes by provider+model when model names collide", (t) => {
  const file = configFile(
    [
      "providers:",
      "  - name: First Provider",
      "    baseUrl: http://127.0.0.1:9999/v1",
      "    models: [shared-model]",
      "  - name: Second Provider",
      "    baseUrl: http://127.0.0.1:9998/v1",
      "    models: [shared-model]",
      "router:",
      "  provider: Second Provider",
      "  model: shared-model",
      "worker:",
      "  provider: first-provider",
      "  model: shared-model",
      "",
    ].join("\n"),
    (fn) => t.after(fn),
  );
  const seed = modelSeedFromConfig(loadConfig(file));
  assert.deepEqual(seed.routing.router, {
    providerId: "second-provider",
    model: "shared-model",
  });
  assert.deepEqual(seed.routing.worker, {
    providerId: "first-provider",
    model: "shared-model",
  });
});

it("keeps legacy configs without model sections unchanged", (t) => {
  const file = configFile("works: [backend]\n", (fn) => t.after(fn));
  const config = loadConfig(file);
  assert.equal(config.models.router, "router-profile");
  assert.deepEqual(config.providers, []);
  assert.equal(config.router.agent_type, undefined);
  assert.equal(config.router.model, undefined);
  assert.equal(config.watchdog.agent_type, undefined);
  assert.equal(config.watchdog.model, undefined);
  assert.equal(config.worker.model, undefined);
  assert.equal(config.router.max_calls, DEFAULT_ROUTER_MAX_CALLS);
  assert.equal(config.worker.max_calls, DEFAULT_WORKER_MAX_CALLS);
});

it("parses per-Run model-call budgets and shares Router's with Watchdog", (t) => {
  const file = configFile(
    "router:\n  max_calls: 7\nworker:\n  max_calls: 100\n",
    (fn) => t.after(fn),
  );
  const config = loadConfig(file);
  assert.equal(config.router.max_calls, 7);
  assert.equal(config.worker.max_calls, 100);
  assert.equal(agentMaxCalls(config, "router"), 7);
  assert.equal(agentMaxCalls(config, "watchdog"), 7);
  assert.equal(agentMaxCalls(config, "worker"), 100);
});

it("lets a worker definition override the worker budget only", (t) => {
  const file = configFile(
    "router:\n  max_calls: 7\nworker:\n  max_calls: 100\n",
    (fn) => t.after(fn),
  );
  const config = loadConfig(file);
  const definition = {
    id: "custom",
    description: "custom",
    systemPrompt: "custom",
    model: "custom",
    tools: ["_read"],
    skills: [],
    max_calls: 3,
  };
  assert.equal(agentMaxCalls(config, "worker", definition), 3);
  assert.equal(agentMaxCalls(config, "router", definition), 7);
  assert.equal(agentMaxCalls(config, "watchdog", definition), 7);
  assert.equal(agentMaxCalls(config, "worker"), 100);
});

it("rejects non-positive or fractional model-call budgets", (t) => {
  for (const value of ["0", "-1", "1.5"]) {
    const file = configFile(`worker:\n  max_calls: ${value}\n`, (fn) =>
      t.after(fn),
    );
    assert.throws(() => loadConfig(file), /max_calls/);
  }
});
