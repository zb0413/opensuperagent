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

process.env.DEFAULT_AGENT_TYPE ??= "pizza";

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
    definition: "docs",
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
      definition: "plan",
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
      definition: "docs",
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
    assert.equal(result.targetDefinition, "plan");
    assert.equal(result.sourceTaskId, source.id);
    const handoffTrigger = (await h.app.store.triggers.get(result.triggerId))!;
    const payload = readTriggerPayload(h.app.paths, handoffTrigger);
    const handoff = payload?.handoff as Record<string, unknown>;
    assert.equal(handoff.targetDefinition, "plan");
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
    assert.equal(result.targetDefinition, "plan");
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
      definition: "plan",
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
    // The downstream Task is reserved synchronously and the id is stable
    // across idempotent repeats.
    assert.ok(first.taskId);
    assert.equal(second.taskId, first.taskId);
    const reserved = await h.app.store.tasks.get(first.taskId);
    assert.ok(reserved);
    assert.equal(reserved.status, "pending");
    assert.equal(reserved.originTriggerId, first.triggerId);
    const trigger = await h.app.store.triggers.findByExternal(
      "handoff",
      `handoff:${source.id}:plan:${source.id}`,
    );
    assert.ok(trigger);
  } finally {
    await h.close();
  }
});

it("keeps worker_completion idempotency separate from a prior handoff", async () => {
  const h = await temporaryApp(undefined, (config) =>
    setFixtureTeams(config, FIXTURE_WORKS, "dev-triage"),
  );
  try {
    const { app } = h;
    const trigger = (await app.submitConsole({ text: "completion notice" })).trigger;
    const started = await app.routerTools.startTask({
      sessionId: "router",
      toolCallId: "start:completion-source",
      runId: "start:completion-source",
      triggerIds: [trigger.id],
      definition: "docs",
      objective: "completion notice",
    });
    await app.store.tasks.complete(
      started.taskId,
      ["pending", "active", "waiting"],
      "completed",
      { outcome: "completed", notice: "done", summary: "done" },
    );

    const handoff = await app.handoffService.requestHandoff({
      sourceTaskId: started.taskId,
      targetDefinition: "dev-triage",
      relationKind: "handoff",
      initiatedBy: "worker",
    });
    const completion = await app.handoffService.requestHandoff({
      sourceTaskId: started.taskId,
      targetDefinition: "dev-triage",
      relationKind: "worker_completion",
      autoDispatch: true,
      initiatedBy: "worker",
    });
    assert.equal(handoff.created, true);
    assert.equal(completion.created, true);
    assert.notEqual(completion.triggerId, handoff.triggerId);

    const completionAgain = await app.handoffService.requestHandoff({
      sourceTaskId: started.taskId,
      targetDefinition: "dev-triage",
      relationKind: "worker_completion",
      autoDispatch: true,
      initiatedBy: "worker",
    });
    assert.equal(completionAgain.triggerId, completion.triggerId);
    assert.equal(completionAgain.created, false);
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
      definition: "docs",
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
    setFixtureTeams(config, ["docs"]);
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
      definition: "plan",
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
      definition: "docs",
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
      notice: "Please confirm to forward to plan",
      summary: "Ready for review",
      artifacts: ["requirements.md"],
      artifactTypes: ["requirements-document"],
      handoff: {
        targetDefinition: "plan",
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
    assert.equal(result.targetDefinition, "plan");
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
      definition: "plan",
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
    setFixtureTeams(config, FIXTURE_WORKS, "dev-triage");
  });
  try {
    const trigger = (await h.app.submitConsole({ text: "investigate the repo" })).trigger;
    const started = await h.app.routerTools.startTask({
      sessionId: "router",
      toolCallId: `start:${trigger.id}`,
      runId: `start:${trigger.id}`,
      triggerIds: [trigger.id],
      definition: "dev-triage",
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
        targetDefinition: "qa",
        objective: "核实相关实现",
        autoDispatch: true,
        relationKind: "reassign",
        reason: "需要验证证据",
      },
    });
    assert.equal(submitted.ok, true);
    assert.equal((await h.app.store.tasks.get(source.id))!.status, "failed");

    const handoffTrigger = await h.app.store.triggers.findByExternal(
      "handoff",
      `handoff:${source.id}:qa:${source.id}`,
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
    assert.equal(child.definition.id, "qa");
    assert.equal(child.parentTaskId, source.id);
    assert.equal(child.sourceTaskId, source.id);
    assert.equal(child.traceId, source.traceId);
    assert.equal(child.handoffTriggerId, handoffTrigger!.id);
    assert.match(child.objective, /需要验证证据/);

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
    assert.equal(after.filter((task) => task.definition.id === "qa").length, 1);
  } finally {
    await h.close();
  }
});

it("confirms a waiting task before forwarding it to the selected team", async () => {
  const h = await temporaryApp();
  try {
    const trigger = (await h.app.submitConsole({ text: "confirm and forward" })).trigger;
    const started = await h.app.routerTools.startTask({
      sessionId: "router",
      toolCallId: "start:confirm-forward",
      runId: "start:confirm-forward",
      triggerIds: [trigger.id],
      definition: "docs",
      objective: "confirm and forward",
    });
    const source = (await h.app.store.tasks.get(started.taskId))!;
    writeFileSync(
      join(source.workspacePath, "requirements.md"),
      "# Requirements\n- confirmed feature\n",
    );

    const submitted = await h.app.workerControls.submitResult({
      taskId: started.taskId,
      sessionId: started.taskId,
      runId: "submit:confirm-forward",
      toolCallId: "submit:confirm-forward",
      outcome: "needs_input",
      notice: "Please confirm",
      summary: "Ready for review",
      artifacts: ["requirements.md"],
      artifactTypes: ["requirements-document"],
      handoff: {
        targetDefinition: "qa",
        objective: "Implement the confirmed requirements",
        artifactTypes: ["requirements-document"],
        relationKind: "handoff",
      },
    });
    assert.equal(submitted.ok, true);
    assert.equal((await h.app.store.tasks.get(started.taskId))!.status, "waiting");

    const confirmed = await h.app.confirmTask(started.taskId);
    assert.equal(confirmed.status, "completed");
    const settled = (await h.app.store.tasks.get(started.taskId))!;
    assert.equal(settled.status, "completed");
    assert.equal(
      settled.result?.handoff?.objective,
      "Implement the confirmed requirements",
    );
    assert.ok(
      (await h.app.events.list(started.taskId)).some(
        (event) => event.kind === "task.confirmed",
      ),
    );

    // A second confirmation is a no-op.
    assert.equal((await h.app.confirmTask(started.taskId)).status, "completed");

    const result = await h.app.createHandoffTask({
      sourceTaskId: started.taskId,
      targetDefinition: "plan",
      objective: settled.result?.handoff?.objective,
      artifactIndex: settled.result?.handoff?.artifactIndex,
    });
    assert.equal(result.targetDefinition, "plan");
    const handoffTrigger = (await h.app.store.triggers.get(result.triggerId))!;
    const payload = readTriggerPayload(h.app.paths, handoffTrigger);
    assert.match(String(payload?.text), /Implement the confirmed requirements/);
    assert.ok(
      await h.app.store.triggers.findByExternal(
        "handoff",
        `handoff:${started.taskId}:plan:${settled.traceId}`,
      ),
    );
    assert.equal(
      await h.app.store.triggers.findByExternal(
        "handoff",
        `handoff:${started.taskId}:qa:${settled.traceId}`,
      ),
      null,
    );

    await h.app.routerTools.startTask({
      sessionId: "router",
      toolCallId: "dispatch:confirmed",
      runId: "dispatch:confirmed",
      triggerIds: [result.triggerId],
      definition: "plan",
      objective: "ignore this objective",
    });
    const chain = await h.app.store.tasks.listByTraceId(settled.traceId);
    const children = chain.filter((task) => task.parentTaskId === started.taskId);
    assert.equal(children.length, 1);
    assert.equal(children[0]!.definition.id, "plan");
  } finally {
    await h.close();
  }
});

it("rejects confirming a task that is not waiting", async () => {
  const h = await temporaryApp();
  try {
    const trigger = (await h.app.submitConsole({ text: "still running" })).trigger;
    const started = await h.app.routerTools.startTask({
      sessionId: "router",
      toolCallId: "start:running",
      runId: "start:running",
      triggerIds: [trigger.id],
      definition: "docs",
      objective: "still running",
    });
    await assert.rejects(
      h.app.confirmTask(started.taskId),
      /not waiting for confirmation/,
    );
    await assert.rejects(h.app.confirmTask("missing-task"), /Task not found/);
  } finally {
    await h.close();
  }
});
