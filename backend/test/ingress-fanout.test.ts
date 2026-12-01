import { it } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { temporaryApp } from "./helpers/harness.js";

it("fans out one shared-thread event to every open subscriber", async () => {
  const h = await temporaryApp();
  const { app } = h;
  await app.start();
  await app.settings.saveAdapter("webhook", {
    enabled: true,
    secret: "fanout-secret",
    callbackUrl: "http://127.0.0.1/callback",
    outboundSecret: "fanout-outbound-secret",
  });
  try {
    const def = (await app.store.catalog.getDefinition("coding"))!;
    const first = await app.store.tasks.insert({
      ownerId: "owner",
      objective: "first",
      definition: def,
      originTriggerId: "fixture",
      workspacePath: join(h.dir, "first"),
      status: "active",
    });
    const second = await app.store.tasks.insert({
      ownerId: "owner",
      objective: "second",
      definition: def,
      originTriggerId: "fixture",
      workspacePath: join(h.dir, "second"),
      status: "active",
    });
    await app.store.tasks.addSubscription(first.id, "thread-shared");
    await app.store.tasks.addSubscription(second.id, "thread-shared", "executor");

    const result = await app.submitExternal({
      source: "webhook",
      externalId: "fanout-1",
      threadId: "thread-shared",
      actorId: "owner",
      preview: "shared update",
      payload: { text: "shared update" },
    });

    assert.equal(result.decision?.kind, "tasks");
    if (result.decision?.kind !== "tasks") throw new Error("expected tasks");
    assert.deepEqual(
      new Set(result.decision.taskIds),
      new Set([first.id, second.id]),
    );
    assert.equal(result.inboxItemIds.length, 2);
    assert.equal((await app.store.inbox.listPending(first.id)).length, 1);
    assert.equal((await app.store.inbox.listPending(second.id)).length, 1);
    assert.equal((await app.store.inbox.listPending("router")).length, 0);
    assert.equal((await app.store.threads.get("thread-shared"))!.lastSeq, 1);
    assert.equal((await app.store.threads.listEvents("thread-shared")).length, 1);
    assert.ok((await app.events.list(first.id)).some((event) => event.kind === "ingress"));
    assert.ok((await app.events.list(second.id)).some((event) => event.kind === "ingress"));

    const duplicate = await app.submitExternal({
      source: "webhook",
      externalId: "fanout-1",
      threadId: "thread-shared",
      actorId: "owner",
      preview: "shared update",
      payload: { text: "shared update" },
    });
    assert.equal(duplicate.duplicate, true);
    assert.equal((await app.store.inbox.listPending(first.id)).length, 1);
    assert.equal((await app.store.inbox.listPending(second.id)).length, 1);
  } finally {
    await h.close();
  }
});
