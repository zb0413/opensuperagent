import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ConsoleView } from "../src/api/console-view.js";
import { temporaryApp } from "./helpers/harness.js";

describe("definition-driven worker models", () => {
  it("expands env references, exposes resolved values and avoids profile routes", async (t) => {
    const previousModel = process.env.DEFAULT_MODEL;
    const previousProvider = process.env.DEFAULT_PROVIDER;
    process.env.DEFAULT_MODEL = "env-worker";
    process.env.DEFAULT_PROVIDER = "Env provider";
    t.after(() => {
      if (previousModel === undefined) delete process.env.DEFAULT_MODEL;
      else process.env.DEFAULT_MODEL = previousModel;
      if (previousProvider === undefined) delete process.env.DEFAULT_PROVIDER;
      else process.env.DEFAULT_PROVIDER = previousProvider;
    });

    const h = await temporaryApp();
    t.after(() => h.close());
    await h.app.settings.saveProvider({
      id: "env-provider",
      name: "Env provider",
      protocol: "openai-compatible",
      baseUrl: "http://127.0.0.1:9999/v1",
      apiKey: "env-key",
      models: ["env-worker"],
      maxTokens: 1024,
    });
    await h.app.settings.saveRouting({
      router: { providerId: "env-provider", model: "env-worker" },
      worker: { providerId: "env-provider", model: "env-worker" },
      watchdog: null,
      profiles: {},
    });

    const definition = (await h.app.store.catalog.getDefinition("coding"))!;
    assert.equal(definition.model, "env-worker");
    assert.equal(definition.provider, "Env provider");
    assert.deepEqual(h.app.settings.routing.profiles, {});

    const resolved = h.app.settings.resolveDefinition(definition);
    assert.equal(resolved.provider, "env-provider");
    assert.equal(resolved.workerModel, "env-worker");
    assert.equal(resolved.maxTokens, 1024);

    const overview = await new ConsoleView(h.app).overview();
    const view = overview.definitions.find((item) => item.id === "coding")!;
    assert.equal(view.model, "env-worker");
    assert.equal(view.resolvedModel, "env-worker");
    assert.equal(view.resolvedProvider, "Env provider");
  });
});
