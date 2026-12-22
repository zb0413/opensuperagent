import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  eventually,
  FIXTURE_WORKS,
  setFixtureTeams,
  temporaryApp,
} from "./helpers/harness.js";
import type { AppConfig } from "../src/config.js";

const enableTriage = (config: AppConfig) => {
  setFixtureTeams(config, FIXTURE_WORKS, "dev-triage");
};

describe("router team-to-triage routing", () => {
  it("forwards new inputs to triage without running the Router LLM", async () => {
    const h = await temporaryApp(undefined, enableTriage);
    try {
      const { app } = h;
      const trigger = (
        await app.submitConsole({ text: "investigate the routing flow" })
      ).trigger;

      assert.equal(await app.routerLoop.tick(), true);

      const triageTasks = (await app.store.tasks.list()).filter(
        (task) => task.definition.id === "dev-triage",
      );
      assert.equal(triageTasks.length, 1);
      assert.ok(
        (await app.store.inbox.listPending(triageTasks[0]!.id)).some(
          (item) => item.triggerId === trigger.id,
        ),
      );
      assert.deepEqual(await app.store.inbox.listPending("router"), []);

      await eventually(async () =>
        (await app.events.list("router")).some(
          (event) => event.kind === "router.triage_forwarded",
        ),
      );
      const journal = await app.events.list("router");
      assert.equal(journal.some((event) => event.kind === "prompt"), false);
    } finally {
      await h.close();
    }
  });

  it("relays a continuation through triage and resumes from copied artifacts", async () => {
    const h = await temporaryApp(undefined, enableTriage);
    try {
      const { app } = h;
      const originalTrigger = (await app.submitConsole({ text: "original work" })).trigger;
      const sourceId = (
        await app.routerTools.startTask({
          sessionId: "router",
          toolCallId: "source-task",
          runId: "source-task",
          triggerIds: [originalTrigger.id],
          definition: "plan",
          objective: "original work",
        })
      ).taskId;
      const source = (await app.store.tasks.get(sourceId))!;
      mkdirSync(join(source.workspacePath, "docs"), { recursive: true });
      writeFileSync(join(source.workspacePath, "docs", "result.md"), "carried over");
      await app.store.tasks.complete(sourceId, ["pending"], "completed", {
        outcome: "completed",
        notice: "done",
        summary: "done",
        artifacts: ["docs/result.md"],
      });

      const continued = await app.continueTask({
        sourceTaskId: sourceId,
        objective: "continue the work",
      });
      // The continuation Task is reserved synchronously and returned so the
      // UI can link to it before the Router classifies the trigger.
      assert.ok(continued.taskId);
      const reserved = (await app.store.tasks.get(continued.taskId))!;
      assert.equal(reserved.status, "pending");
      assert.equal(reserved.originTriggerId, continued.trigger.id);
      assert.equal(await app.routerLoop.tick(), true);
      const triage = (await app.store.tasks.list()).find(
        (task) => task.definition.id === "dev-triage",
      );
      assert.ok(triage);
      // The Router adopts the reserved Task by originTriggerId, so the id
      // returned to the UI stays stable after classification.
      assert.equal(triage!.id, continued.taskId);
      assert.equal(triage!.parentTaskId, sourceId);
      assert.match(triage!.objective, /Continuation relay/);

      // Triage only relays: even a different requested target cannot change
      // the original worker or the lineage of the continuation child.
      await app.store.tasks.complete(triage!.id, ["pending"], "completed", {
        outcome: "completed",
        notice: "forwarded",
        summary: "relay",
        handoff: {
          targetDefinition: "qa",
          relationKind: "continue",
          autoDispatch: true,
        },
      });
      await app.handoffService.requestHandoff({
        sourceTaskId: triage!.id,
        initiatedBy: "worker",
        relationKind: "continue",
        targetDefinition: "qa",
      });
      assert.equal(await app.routerLoop.tick(), true);

      const child = (await app.store.tasks.list()).find(
        (task) => task.parentTaskId === sourceId && task.definition.id === "plan",
      );
      assert.ok(child);
      assert.equal(child!.sourceTaskId, source.sourceTaskId || source.id);
      assert.equal(child!.traceId, source.traceId);
      assert.match(child!.objective, /Artifacts carried over from the previous Task/);
      assert.equal(
        readFileSync(join(child!.workspacePath, "docs", "result.md"), "utf8"),
        "carried over",
      );
    } finally {
      await h.close();
    }
  });

  it("groups inputs from the same thread into one triage task", async () => {
    const h = await temporaryApp(undefined, enableTriage);
    try {
      const { app } = h;
      const threadId = "console:triage-thread";
      const first = (
        await app.submitConsole({ text: "first question", threadId })
      ).trigger;
      const second = (
        await app.submitConsole({ text: "follow-up question", threadId })
      ).trigger;

      assert.equal(await app.routerLoop.tick(), true);

      const triageTasks = (await app.store.tasks.list()).filter(
        (task) => task.definition.id === "dev-triage",
      );
      assert.equal(triageTasks.length, 1);
      const pending = await app.store.inbox.listPending(triageTasks[0]!.id);
      assert.ok(pending.some((item) => item.triggerId === first.id));
      assert.ok(pending.some((item) => item.triggerId === second.id));
    } finally {
      await h.close();
    }
  });

  it("falls back to Router dispatch by worker id/description when triage is disabled", async () => {
    const h = await temporaryApp();
    try {
      const { app } = h;
      assert.equal(app.isWorkerEnabled("dev-triage"), false);
      await app.submitConsole({ text: "fix the flaky login test" });

      assert.equal(await app.routerLoop.tick(), true);

      const tasks = await app.store.tasks.list();
      assert.equal(tasks.some((task) => task.definition.id === "dev-triage"), false);
      assert.ok(tasks.some((task) => task.definition.id === "plan"));
      await eventually(async () =>
        (await app.events.list("router")).some(
          (event) => event.kind === "prompt",
        ),
      );
      assert.equal(
        (await app.events.list("router")).some(
          (event) => event.kind === "router.triage_forwarded",
        ),
        false,
      );
    } finally {
      await h.close();
    }
  });

  it("leaves explicit handoffs on the Router target path", async () => {
    const h = await temporaryApp(undefined, enableTriage);
    try {
      const { app } = h;
      const handoff = await app.ingress.accept({
        source: "handoff",
        externalId: "fixture:handoff-no-auto",
        preview: "Handoff to plan without auto dispatch",
        forceRouter: true,
        payload: {
          text: "verify the change",
          handoff: { targetDefinition: "qa", autoDispatch: false },
        },
      });
      assert.equal(handoff.decision?.kind, "router");

      assert.equal(await app.routerLoop.tick(), true);

      const tasks = await app.store.tasks.list();
      assert.equal(tasks.some((task) => task.definition.id === "dev-triage"), false);
      const routed = tasks.find((task) => task.definition.id === "plan");
      assert.ok(routed);
      assert.ok(
        (await app.store.inbox.listPending(routed!.id)).some(
          (item) => item.triggerId === handoff.trigger.id,
        ),
      );
    } finally {
      await h.close();
    }
  });

  it("does not duplicate triage tasks on repeated ticks", async () => {
    const h = await temporaryApp(undefined, enableTriage);
    try {
      const { app } = h;
      await app.submitConsole({ text: "route once" });

      assert.equal(await app.routerLoop.tick(), true);
      const afterFirst = (await app.store.tasks.list()).filter(
        (task) => task.definition.id === "dev-triage",
      );
      assert.equal(afterFirst.length, 1);

      assert.equal(await app.routerLoop.tick(), false);
      const afterSecond = (await app.store.tasks.list()).filter(
        (task) => task.definition.id === "dev-triage",
      );
      assert.equal(afterSecond.length, 1);
    } finally {
      await h.close();
    }
  });

  it("claims start_task atomically when two forwards race for one trigger", async () => {
    const h = await temporaryApp(undefined, enableTriage);
    try {
      const { app } = h;
      const trigger = (
        await app.submitConsole({ text: "route once concurrently" })
      ).trigger;
      const input = {
        sessionId: "router",
        toolCallId: `triage-forward:fixture:thread:${trigger.threadId}`,
        runId: `triage-forward:${trigger.id}`,
        triggerIds: [trigger.id],
        team: "fixture",
        definition: "dev-triage",
        objective: "route once concurrently",
      };

      const results = await Promise.all([
        app.routerTools.startTask(input),
        app.routerTools.startTask(input),
      ]);

      assert.equal(results[0]!.taskId, results[1]!.taskId);
      const triageTasks = (await app.store.tasks.list()).filter(
        (task) => task.definition.id === "dev-triage",
      );
      assert.equal(triageTasks.length, 1);
      assert.equal(triageTasks[0]!.id, results[0]!.taskId);
      assert.deepEqual(
        (await app.store.toolActions.get(input.sessionId, input.toolCallId))!
          .result,
        results[0],
      );
    } finally {
      await h.close();
    }
  });

  it("releases a failed start_task claim so the same call can be retried", async () => {
    const h = await temporaryApp(undefined, enableTriage);
    try {
      const { app } = h;
      const trigger = (await app.submitConsole({ text: "retry routing" })).trigger;
      const input = {
        sessionId: "router",
        toolCallId: "triage-forward-retry",
        runId: "triage-forward-retry",
        triggerIds: [trigger.id],
        team: "missing-team",
        definition: "dev-triage",
        objective: "retry routing",
      };

      await assert.rejects(
        () => app.routerTools.startTask(input),
        /Unknown team/,
      );
      assert.equal(
        await app.store.toolActions.get(input.sessionId, input.toolCallId),
        null,
      );

      const retried = await app.routerTools.startTask({
        ...input,
        team: "fixture",
      });
      assert.equal(retried.created, true);
    } finally {
      await h.close();
    }
  });
});
