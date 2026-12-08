import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { setFixtureTeams, temporaryApp } from "./helpers/harness.js";
import { ConsoleView } from "../src/api/console-view.js";
import { buildRouterSystemPrompt } from "../src/router/prompts.js";
import type { AppConfig } from "../src/config.js";

const onlyCoding = (config: AppConfig) => {
  setFixtureTeams(config, ["coding"]);
};

describe("team workers allowlist", () => {
  it("shows only listed definitions in prompts, API and console", async () => {
    const h = await temporaryApp(undefined, onlyCoding);
    try {
      assert.deepEqual(
        (await h.app.enabledDefinitions()).map((definition) => definition.id),
        ["coding"],
      );
      assert.equal(h.app.isWorkerEnabled("coding"), true);
      assert.equal(h.app.isWorkerEnabled("docs"), false);

      const prompt = buildRouterSystemPrompt(
        h.app.config,
        await h.app.enabledDefinitions(),
      );
      assert.match(prompt, /^- coding:/m);
      assert.doesNotMatch(prompt, /^- docs:/m);

      assert.deepEqual(
        (await new ConsoleView(h.app).overview()).definitions.map((d) => d.id),
        ["coding"],
      );

      await h.api.start();
      const definitions = (await (
        await fetch(`${h.api.url}/api/definitions`)
      ).json()) as { definitions: { id: string }[] };
      assert.deepEqual(
        definitions.definitions.map((d) => d.id),
        ["coding"],
      );
      const system = (await (
        await fetch(`${h.api.url}/api/system`)
      ).json()) as { definitions: number };
      assert.equal(system.definitions, 1);
    } finally {
      await h.close();
    }
  });

  it("rejects start_task for definitions outside team workers", async () => {
    const h = await temporaryApp(undefined, onlyCoding);
    try {
      const trigger = (await h.app.submitConsole({ text: "Do work" })).trigger;
      const base = {
        sessionId: "test-session",
        runId: "test-run",
        triggerIds: [trigger.id],
        objective: "Disabled worker",
      };
      await assert.rejects(
        () =>
          h.app.routerTools.startTask({
            ...base,
            toolCallId: "docs",
            definition: "docs",
          }),
        /not enabled by team workers/,
      );
      const created = await h.app.routerTools.startTask({
        ...base,
        toolCallId: "coding",
        definition: "coding",
      });
      assert.equal(created.created, true);
      assert.equal(
        (await h.app.store.tasks.get(created.taskId))!.definition.id,
        "coding",
      );
    } finally {
      await h.close();
    }
  });

  it("disables every worker when no team is configured", async () => {
    const h = await temporaryApp(undefined, (config) => {
      config.teams = [];
    });
    try {
      assert.deepEqual(await h.app.enabledDefinitions(), []);
      const prompt = buildRouterSystemPrompt(
        h.app.config,
        await h.app.enabledDefinitions(),
      );
      assert.match(prompt, /Active Worker definitions:\n\(none\)/);
      const trigger = (await h.app.submitConsole({ text: "Nobody available" })).trigger;
      await assert.rejects(
        () =>
          h.app.routerTools.startTask({
            sessionId: "test-session",
            runId: "test-run",
            toolCallId: "coding",
            triggerIds: [trigger.id],
            definition: "coding",
            objective: "Must not start",
          }),
        /not enabled by team workers/,
      );
    } finally {
      await h.close();
    }
  });

  it("skips open tasks of disabled definitions without changing their status", async () => {
    const h = await temporaryApp(undefined, onlyCoding);
    try {
      const store = h.app.store;
      const trigger = await store.triggers.insert({
        source: "console",
        externalId: "disabled-task",
        threadId: null,
        actorId: "user",
        payloadRef: "test",
        preview: "disabled task",
        status: "routed",
      });
      const task = await store.tasks.insert({
        ownerId: "user",
        objective: "Should not run",
        definition: (await store.catalog.getDefinition("docs"))!,
        originTriggerId: trigger.id,
        workspacePath: join(h.dir, "workspace-disabled"),
        status: "pending",
      });
      await store.inbox.insertOrGet({ target: task.id, triggerId: trigger.id });

      assert.equal(await h.app.workerLoop.tick(task.id), false);
      assert.equal((await store.tasks.get(task.id))!.status, "pending");
      assert.equal(await h.app.workerLoop.tickAll(), 0);
      assert.equal((await store.tasks.get(task.id))!.status, "pending");
    } finally {
      await h.close();
    }
  });
});
