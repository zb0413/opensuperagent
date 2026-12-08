import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { it } from "node:test";
import {
  FIXTURE_WORKS,
  setFixtureTeams,
  temporaryApp,
} from "./helpers/harness.js";
import { readTriggerPayload } from "../src/ingress/text.js";

async function prepareSource(
  app: Awaited<ReturnType<typeof temporaryApp>>["app"],
  options: { text?: string; document?: string; threadId?: string } = {},
) {
  const text = options.text ?? "document the needs";
  const trigger = (
    await app.submitConsole({ text, threadId: options.threadId })
  ).trigger;
  const started = await app.routerTools.startTask({
    sessionId: "router",
    toolCallId: `start:${trigger.id}`,
    runId: `start:${trigger.id}`,
    triggerIds: [trigger.id],
    definition: "requirements-analysis",
    objective: text,
  });
  const source = (await app.store.tasks.get(started.taskId))!;
  writeFileSync(
    join(source.workspacePath, "requirements.md"),
    options.document ?? "# Requirements\n- build a thing\n",
  );
  await app.store.tasks.complete(
    source.id,
    ["pending", "active", "waiting"],
    "completed",
    {
      outcome: "completed",
      notice: "Ready",
      summary: "Ready",
      artifacts: ["requirements.md"],
      artifactTypes: ["requirements-document"],
    },
  );
  return source;
}

it("forces a continue handoff to reuse the original worker and lineage", async () => {
  const h = await temporaryApp();
  try {
    const trigger = (await h.app.submitConsole({ text: "original work" })).trigger;
    const started = await h.app.routerTools.startTask({
      sessionId: "router",
      toolCallId: "continue-source",
      runId: "continue-source",
      triggerIds: [trigger.id],
      definition: "coding",
      objective: "original work",
    });
    const source = (await h.app.store.tasks.get(started.taskId))!;
    await h.app.store.tasks.complete(source.id, ["pending"], "completed", {
      outcome: "completed",
      notice: "done",
      summary: "done",
    });

    const relayTrigger = (await h.app.submitConsole({ text: "relay" })).trigger;
    const relay = await h.app.routerTools.startTask({
      sessionId: "router",
      toolCallId: "continue-relay",
      runId: "continue-relay",
      triggerIds: [relayTrigger.id],
      definition: "requirements-analysis",
      objective: "relay",
      sourceTaskId: source.id,
      parentTaskId: source.id,
      traceId: source.traceId,
    });
    await h.app.store.tasks.complete(relay.taskId, ["pending"], "completed", {
      outcome: "completed",
      notice: "forwarded",
      summary: "relay",
    });

    const result = await h.app.handoffService.requestHandoff({
      sourceTaskId: relay.taskId,
      initiatedBy: "worker",
      relationKind: "continue",
      targetDefinition: "qa",
    });
    assert.equal(result.targetDefinition, "coding");
    assert.equal(result.sourceTaskId, source.id);
    const handoffTrigger = (await h.app.store.triggers.get(result.triggerId))!;
    const payload = readTriggerPayload(h.app.paths, handoffTrigger);
    const handoff = payload?.handoff as Record<string, unknown>;
    assert.equal(handoff.targetDefinition, "coding");
    assert.equal(handoff.relationKind, "continue");
    assert.equal(handoff.autoDispatch, true);
    assert.equal(handoff.continueFromTaskId, source.id);
    assert.equal(handoff.parentTaskId, source.id);
  } finally {
    await h.close();
  }
});

it("routes a handoff through the router inbox with lineage and journal events", async () => {
  const h = await temporaryApp();
  try {
    const source = await prepareSource(h.app);
    const result = await h.app.handoffService.requestHandoff({
      sourceTaskId: source.id,
      initiatedBy: "api",
    });
    assert.equal(result.status, "routed");
    assert.equal(result.sourceTaskId, source.id);
    assert.equal(result.targetDefinition, "coding");
    assert.equal(result.traceId, source.id);

    const trigger = (await h.app.store.triggers.get(result.triggerId))!;
    assert.equal(trigger.source, "handoff");
    const inbox = await h.app.store.inbox.listPending("router");
    assert.ok(inbox.some((item) => item.triggerId === trigger.id));
    const payload = readTriggerPayload(h.app.paths, trigger);
    const handoff = payload?.handoff as Record<string, unknown>;
    assert.equal(handoff.sourceTaskId, source.id);
    assert.equal(handoff.parentTaskId, source.id);
    assert.equal(handoff.traceId, source.id);

    const journal = await h.app.events.list(source.id);
    assert.ok(journal.some((event) => event.kind === "handoff"));
    const routerJournal = await h.app.events.list("router");
    assert.ok(routerJournal.some((event) => event.kind === "handoff.routed"));

    const dispatched = await h.app.routerTools.startTask({
      sessionId: "router",
      toolCallId: "dispatch:handoff",
      runId: "dispatch:handoff",
      triggerIds: [trigger.id],
      definition: "coding",
      objective: "ignore this objective",
    });
    const child = (await h.app.store.tasks.get(dispatched.taskId))!;
    assert.equal(child.parentTaskId, source.id);
    assert.equal(child.sourceTaskId, source.id);
    assert.equal(child.traceId, source.id);
    assert.equal(child.handoffTriggerId, trigger.id);
    assert.match(child.objective, /build a thing/);
    assert.doesNotMatch(child.objective, /ignore this objective/);
  } finally {
    await h.close();
  }
});

it("is idempotent per source task and target worker", async () => {
  const h = await temporaryApp();
  try {
    const source = await prepareSource(h.app);
    const first = await h.app.handoffService.requestHandoff({
      sourceTaskId: source.id,
      initiatedBy: "api",
    });
    const second = await h.app.handoffService.requestHandoff({
      sourceTaskId: source.id,
      initiatedBy: "api",
    });
    assert.equal(second.triggerId, first.triggerId);
    assert.equal(second.created, false);
    const trigger = await h.app.store.triggers.findByExternal(
      "handoff",
      `handoff:${source.id}:coding:${source.id}`,
    );
    assert.ok(trigger);
  } finally {
    await h.close();
  }
});

it("rejects an incomplete source task or a disabled target worker", async () => {
  const h = await temporaryApp();
  try {
    const trigger = (await h.app.submitConsole({ text: "not done" })).trigger;
    const started = await h.app.routerTools.startTask({
      sessionId: "router",
      toolCallId: "start:incomplete",
      runId: "start:incomplete",
      triggerIds: [trigger.id],
      definition: "requirements-analysis",
      objective: "not done",
    });
    await assert.rejects(
      h.app.handoffService.requestHandoff({
        sourceTaskId: started.taskId,
        initiatedBy: "api",
      }),
      /completed before handoff/,
    );
  } finally {
    await h.close();
  }

  const disabled = await temporaryApp(undefined, (config) => {
    setFixtureTeams(config, ["requirements-analysis"]);
  });
  try {
    const source = await prepareSource(disabled.app);
    await assert.rejects(
      disabled.app.handoffService.requestHandoff({
        sourceTaskId: source.id,
        initiatedBy: "api",
      }),
      /not enabled by team workers/,
    );
  } finally {
    await disabled.close();
  }
});

it("starts a handoff from a worker's _submit_result directive", async () => {
  const h = await temporaryApp();
  try {
    const trigger = (await h.app.submitConsole({ text: "worker work" })).trigger;
    const started = await h.app.routerTools.startTask({
      sessionId: "router",
      toolCallId: "start:worker",
      runId: "start:worker",
      triggerIds: [trigger.id],
      definition: "coding",
      objective: "worker work",
    });
    const pending = await h.app.store.inbox.listPending(started.taskId);
    await h.app.store.inbox.markDone(pending.map((item) => item.id));
    const submitted = await h.app.workerControls.submitResult({
      taskId: started.taskId,
      sessionId: started.taskId,
      runId: "submit:worker",
      toolCallId: "submit:with-handoff",
      outcome: "completed",
      notice: "done",
      summary: "done",
      handoff: { targetDefinition: "qa", objective: "verify the change" },
    });
    assert.equal(submitted.ok, true);
    const journal = await h.app.events.list(started.taskId);
    assert.ok(journal.some((event) => event.kind === "handoff"));
    const handoffTrigger = await h.app.store.triggers.findByExternal(
      "handoff",
      `handoff:${started.taskId}:qa:${started.taskId}`,
    );
    assert.ok(handoffTrigger);
    const payload = readTriggerPayload(h.app.paths, handoffTrigger!);
    assert.match(String(payload?.text), /verify the change/);
  } finally {
    await h.close();
  }
});

it("keeps a deferred handoff in waiting until it is approved", async () => {
  const h = await temporaryApp();
  try {
    const trigger = (await h.app.submitConsole({ text: "deferred handoff" })).trigger;
    const started = await h.app.routerTools.startTask({
      sessionId: "router",
      toolCallId: "start:deferred",
      runId: "start:deferred",
      triggerIds: [trigger.id],
      definition: "requirements-analysis",
      objective: "deferred handoff",
    });
    const source = (await h.app.store.tasks.get(started.taskId))!;
    writeFileSync(
      join(source.workspacePath, "requirements.md"),
      "# Requirements\n- deferred feature\n",
    );

    // A waiting task without a directive is still incomplete.
    await h.app.store.tasks.complete(
      started.taskId,
      ["pending", "active", "waiting"],
      "waiting",
      {
        outcome: "needs_input",
        notice: "Please review",
        summary: "Drafted",
        artifacts: ["requirements.md"],
        artifactTypes: ["requirements-document"],
      },
    );
    await assert.rejects(
      h.app.handoffService.requestHandoff({
        sourceTaskId: started.taskId,
        initiatedBy: "api",
      }),
      /completed before handoff/,
    );

    // needs_input with a directive parks the task and does not forward yet.
    const submitted = await h.app.workerControls.submitResult({
      taskId: started.taskId,
      sessionId: started.taskId,
      runId: "submit:deferred",
      toolCallId: "submit:deferred",
      outcome: "needs_input",
      notice: "Please confirm to forward to coding",
      summary: "Ready for review",
      artifacts: ["requirements.md"],
      artifactTypes: ["requirements-document"],
      handoff: {
        targetDefinition: "coding",
        objective: "Implement the confirmed requirements",
        artifactTypes: ["requirements-document"],
        relationKind: "handoff",
      },
    });
    assert.equal(submitted.ok, true);
    assert.equal((await h.app.store.tasks.get(started.taskId))!.status, "waiting");
    assert.ok(
      !(await h.app.events.list(started.taskId)).some(
        (event) => event.kind === "handoff",
      ),
    );

    const result = await h.app.handoffService.requestHandoff({
      sourceTaskId: started.taskId,
      initiatedBy: "api",
    });
    assert.equal(result.status, "routed");
    assert.equal(result.targetDefinition, "coding");
    assert.equal((await h.app.store.tasks.get(started.taskId))!.status, "completed");
    const handoffTrigger = (await h.app.store.triggers.get(result.triggerId))!;
    const payload = readTriggerPayload(h.app.paths, handoffTrigger);
    assert.match(String(payload?.text), /Implement the confirmed requirements/);
    assert.match(String(payload?.text), /deferred feature/);
    assert.ok(
      (await h.app.events.list(started.taskId)).some(
        (event) => event.kind === "handoff",
      ),
    );
  } finally {
    await h.close();
  }
});

it("forces handoff triggers to the router even when the thread has an open task", async () => {
  const h = await temporaryApp();
  try {
    const threadId = "thread-force-router";
    const source = await prepareSource(h.app, { threadId });
    const extra = (await h.app.submitConsole({ text: "still open", threadId })).trigger;
    await h.app.routerTools.startTask({
      sessionId: "router",
      toolCallId: `start:${extra.id}`,
      runId: `start:${extra.id}`,
      triggerIds: [extra.id],
      definition: "coding",
      objective: "still open",
    });
    const result = await h.app.handoffService.requestHandoff({
      sourceTaskId: source.id,
      initiatedBy: "api",
    });
    const inbox = await h.app.store.inbox.listPending("router");
    assert.ok(inbox.some((item) => item.triggerId === result.triggerId));
  } finally {
    await h.close();
  }
});

it("auto-dispatches a triage reassign and records the task lineage", async () => {
  const h = await temporaryApp(undefined, (config) => {
    setFixtureTeams(config, FIXTURE_WORKS, "triage");
  });
  try {
    const trigger = (await h.app.submitConsole({ text: "investigate the repo" })).trigger;
    const started = await h.app.routerTools.startTask({
      sessionId: "router",
      toolCallId: `start:${trigger.id}`,
      runId: `start:${trigger.id}`,
      triggerIds: [trigger.id],
      definition: "triage",
      objective: "investigate the repo",
    });
    const source = (await h.app.store.tasks.get(started.taskId))!;
    const pending = await h.app.store.inbox.listPending("router");
    await h.app.store.inbox.markDone([...pending.map((item) => item.id)]);

    const submitted = await h.app.workerControls.submitResult({
      taskId: source.id,
      sessionId: source.id,
      runId: "submit:triage",
      toolCallId: "submit:triage-reassign",
      outcome: "failed",
      notice: "已改派",
      summary: "需要调研",
      handoff: {
        targetDefinition: "research",
        objective: "调查相关实现",
        autoDispatch: true,
        relationKind: "reassign",
        reason: "需要仓库证据",
      },
    });
    assert.equal(submitted.ok, true);
    assert.equal((await h.app.store.tasks.get(source.id))!.status, "failed");

    const handoffTrigger = await h.app.store.triggers.findByExternal(
      "handoff",
      `handoff:${source.id}:research:${source.id}`,
    );
    assert.ok(handoffTrigger);
    const payload = readTriggerPayload(h.app.paths, handoffTrigger!);
    const handoff = payload?.handoff as Record<string, unknown>;
    assert.equal(handoff.autoDispatch, true);
    assert.equal(handoff.relationKind, "reassign");
    assert.equal(handoff.sourceOutcome, "failed");

    assert.equal(await h.app.routerLoop.tick(), true);
    const chain = await h.app.store.tasks.listByTraceId(source.traceId);
    const child = chain.find((task) => task.handoffTriggerId === handoffTrigger!.id);
    assert.ok(child);
    assert.equal(child.definition.id, "research");
    assert.equal(child.parentTaskId, source.id);
    assert.equal(child.sourceTaskId, source.id);
    assert.equal(child.traceId, source.traceId);
    assert.equal(child.handoffTriggerId, handoffTrigger!.id);
    assert.match(child.objective, /需要仓库证据/);

    const journal = await h.app.events.list(child.id);
    const dispatched = journal.find((event) => event.kind === "reassign.dispatched");
    assert.ok(dispatched);
    const dispatchedPayload = dispatched!.payload as Record<string, unknown>;
    assert.equal(dispatchedPayload.sourceTaskId, source.id);
    assert.equal(dispatchedPayload.targetTaskId, child.id);
    assert.equal(dispatchedPayload.relationKind, "reassign");
    assert.equal(
      (await h.app.store.inbox.listPending("router")).some(
        (item) => item.triggerId === handoffTrigger!.id,
      ),
      false,
    );

    assert.equal(await h.app.routerLoop.tick(), false);
    const after = await h.app.store.tasks.listByTraceId(source.traceId);
    assert.equal(after.filter((task) => task.definition.id === "research").length, 1);
  } finally {
    await h.close();
  }
});
