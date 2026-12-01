import { it } from "node:test";
import assert from "node:assert/strict";
import { temporaryApp, temporaryStore } from "./helpers/harness.js";
import { currentClient } from "../src/storage/client.js";

it("projects triggers into a durable Thread event sequence", async () => {
  const h = await temporaryApp();
  const { app } = h;
  try {
    const first = await app.ingress.accept({
      source: "console",
      externalId: "thread-event-1",
      threadId: "thread-events",
      actorId: "owner",
      preview: "first message",
      payload: { text: "first message" },
    });
    const second = await app.ingress.accept({
      source: "console",
      externalId: "thread-event-2",
      threadId: "thread-events",
      actorId: "owner",
      preview: "second message",
      payload: { text: "second message" },
    });

    const thread = await app.store.threads.get("thread-events");
    assert.ok(thread);
    assert.equal(thread.source, "console");
    assert.equal(thread.externalKey, "thread-events");
    assert.equal(thread.status, "active");
    assert.equal(thread.ownerTaskId, null);
    assert.equal(thread.lastSeq, 2);

    const events = await app.store.threads.listEvents("thread-events");
    assert.deepEqual(
      events.map((event) => event.seq),
      [1, 2],
    );
    assert.equal(events[0]!.triggerId, first.trigger.id);
    assert.equal(events[1]!.triggerId, second.trigger.id);
    assert.equal(events[0]!.summary, "first message");
    assert.equal(events[0]!.payloadRef, first.trigger.payloadRef);
    assert.equal(events[0]!.kind, "trigger");

    const afterFirst = await app.store.threads.listEvents("thread-events", 1);
    assert.deepEqual(
      afterFirst.map((event) => event.seq),
      [2],
    );

    const duplicate = await app.ingress.accept({
      source: "console",
      externalId: "thread-event-2",
      threadId: "thread-events",
      actorId: "owner",
      preview: "second message",
      payload: { text: "second message" },
    });
    assert.equal(duplicate.duplicate, true);
    assert.equal((await app.store.threads.get("thread-events"))!.lastSeq, 2);

    await app.ingress.accept({
      source: "console",
      externalId: "no-thread-1",
      preview: "threadless",
      payload: { text: "threadless" },
    });
    assert.equal((await app.store.threads.get("thread-events"))!.lastSeq, 2);
  } finally {
    await h.close();
  }
});

it("persists Thread events in sequence", async () => {
  const h = await temporaryStore();
  try {
    await h.store.threads.ensure({
      id: "persistent-thread",
      source: "console",
      externalKey: "persistent-thread",
    });
    const first = await h.store.threads.appendEvent({
      threadId: "persistent-thread",
      kind: "trigger",
      summary: "persisted message",
      payloadRef: "persisted.json",
    });
    const second = await h.store.threads.appendEvent({
      threadId: "persistent-thread",
      kind: "assistant",
      summary: "persisted reply",
    });
    assert.equal(first.seq, 1);
    assert.equal(second.seq, 2);

    const events = await h.store.threads.listEvents("persistent-thread");
    assert.deepEqual(
      events.map((event) => event.seq),
      [1, 2],
    );
    assert.equal(events[0]!.summary, "persisted message");
    assert.equal(events[1]!.summary, "persisted reply");
    assert.equal((await h.store.threads.get("persistent-thread"))!.lastSeq, 2);

    const rows = await currentClient().threadEvent.findMany({
      where: { threadId: "persistent-thread" },
      orderBy: { seq: "asc" },
    });
    assert.equal(rows.length, 2);
    assert.deepEqual(rows.map((row) => row.kind), ["trigger", "assistant"]);
  } finally {
    await h.close();
  }
});
