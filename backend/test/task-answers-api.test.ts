import { it } from "node:test";
import assert from "node:assert/strict";
import { createTaskForTrigger } from "../src/tasks/create.js";
import {
  eventually,
  setFixtureTeams,
  temporaryApp,
} from "./helpers/harness.js";

process.env.DEFAULT_AGENT_TYPE ??= "pizza";

function request(h: Awaited<ReturnType<typeof temporaryApp>>, path: string, body: unknown) {
  return fetch(h.api.url + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function startWaitingTask(
  h: Awaited<ReturnType<typeof temporaryApp>>,
  result: Record<string, unknown>,
) {
  const trigger = (await h.app.submitConsole({ text: "collect answers" })).trigger;
  const { taskId } = await h.app.routerTools.startTask({
    sessionId: "router",
    runId: `answers-${trigger.id}`,
    toolCallId: `start-${trigger.id}`,
    triggerIds: [trigger.id],
    definition: "coding",
    objective: "collect answers",
  });
  await h.app.store.inbox.cancelPending(taskId);
  await h.app.store.tasks.complete(
    taskId,
    ["pending", "active", "waiting"],
    "waiting",
    {
      outcome: "needs_input",
      notice: "Need input",
      summary: "Need input",
      ...result,
    },
  );
  return taskId;
}

it("saves structured answers and resumes the original task without handoff", async () => {
  const h = await temporaryApp();
  await h.api.start();
  try {
    const taskId = await startWaitingTask(h, {
      notice: "Choose a format",
      summary: "Choose a format",
      questions: [
        {
          id: "format",
          type: "single",
          prompt: "Which format?",
          options: ["Markdown", "JSON"],
          required: true,
        },
      ],
    });

    const response = await request(h, `/api/tasks/${taskId}/answers`, {
      answers: [{ id: "format", value: "Markdown" }],
    });
    assert.equal(response.status, 200);
    const body = (await response.json()) as {
      resumed: boolean;
      task: { status: string };
    };
    assert.equal(body.resumed, true);
    assert.equal(body.task.status, "active");

    const task = (await h.app.store.tasks.get(taskId))!;
    assert.equal(task.status, "active");
    assert.match(task.objective, /用户确认的答案/);
    assert.match(task.objective, /Markdown/);
    assert.deepEqual(task.result?.answers, [
      { id: "format", value: "Markdown" },
    ]);
    assert.equal(task.result?.handoff, undefined);

    const pending = await h.app.store.inbox.listPending(taskId);
    assert.equal(pending.length, 1);
    const trigger = await h.app.store.triggers.get(pending[0]!.triggerId);
    assert.equal(trigger?.source, "system");

    const repeated = await request(h, `/api/tasks/${taskId}/answers`, {
      answers: [{ id: "format", value: "JSON" }],
    });
    assert.equal(repeated.status, 409);
  } finally {
    await h.close();
  }
});

it("accepts free text for legacy notice-only waiting tasks", async () => {
  const h = await temporaryApp();
  await h.api.start();
  try {
    const notice = "Describe the preferred output format.";
    const taskId = await startWaitingTask(h, { notice, summary: "Clarify format" });

    const response = await request(h, `/api/tasks/${taskId}/answers`, {
      answers: [{ id: "q1", value: "Use Markdown tables" }],
    });
    assert.equal(response.status, 200);

    const task = (await h.app.store.tasks.get(taskId))!;
    assert.equal(task.status, "active");
    assert.equal(task.result?.questions?.[0]?.type, "text");
    assert.equal(task.result?.questions?.[0]?.prompt, notice);
    assert.match(task.objective, /Use Markdown tables/);
  } finally {
    await h.close();
  }
});

it("resumes an answered task even when its worker is not in the active team", async () => {
  const h = await temporaryApp(undefined, (config) =>
    setFixtureTeams(config, ["triage"]),
  );
  try {
    assert.equal(h.app.isWorkerEnabled("coding"), false);
    const definition = (await h.app.store.catalog.getDefinition("coding"))!;
    const trigger = (await h.app.submitConsole({ text: "cross team answers" })).trigger;
    const task = await createTaskForTrigger({
      store: h.app.store,
      paths: h.app.paths,
      workspaces: h.app.workspaces,
      goalWorkspaces: h.app.goalWorkspaces,
      ownerId: trigger.actorId ?? "owner",
      objective: "cross team answers",
      definition,
      originTriggerId: trigger.id,
    });
    await h.app.store.inbox.cancelPending(task.id);
    await h.app.store.tasks.complete(
      task.id,
      ["pending", "active"],
      "waiting",
      {
        outcome: "needs_input",
        notice: "Choose a format",
        summary: "Choose a format",
        questions: [
          {
            id: "format",
            type: "single",
            prompt: "Which format?",
            options: ["Markdown", "JSON"],
            required: true,
          },
        ],
      },
    );

    const result = await h.app.submitTaskAnswers({
      taskId: task.id,
      answers: [{ id: "format", value: "Markdown" }],
    });
    assert.equal(result.resumed, true);
    assert.equal(await h.app.workerLoop.tick(task.id), true);
  } finally {
    await h.close();
  }
});

it("runs the worker automatically after answers are submitted through the API", async () => {
  const h = await temporaryApp(undefined, (config) =>
    setFixtureTeams(config, ["triage"]),
  );
  await h.api.start();
  try {
    assert.equal(h.app.isWorkerEnabled("coding"), false);
    const definition = (await h.app.store.catalog.getDefinition("coding"))!;
    const trigger = await h.app.store.triggers.insert({
      source: "system",
      externalId: `test-answer-pump:${Date.now()}`,
      threadId: null,
      actorId: "owner",
      payloadRef: "test:answer-pump",
      preview: "cross team API answers",
      status: "routed",
    });
    const task = await createTaskForTrigger({
      store: h.app.store,
      paths: h.app.paths,
      workspaces: h.app.workspaces,
      goalWorkspaces: h.app.goalWorkspaces,
      ownerId: "owner",
      objective: "cross team API answers",
      definition,
      originTriggerId: trigger.id,
    });
    await h.app.store.inbox.cancelPending(task.id);
    await h.app.store.tasks.complete(
      task.id,
      ["pending", "active"],
      "waiting",
      {
        outcome: "needs_input",
        notice: "Choose a format",
        summary: "Choose a format",
        questions: [
          {
            id: "format",
            type: "single",
            prompt: "Which format?",
            options: ["Markdown", "JSON"],
            required: true,
          },
        ],
      },
    );

    const response = await request(h, `/api/tasks/${task.id}/answers`, {
      answers: [{ id: "format", value: "Markdown" }],
    });
    assert.equal(response.status, 200);
    await eventually(async () => {
      const current = await h.app.store.tasks.get(task.id);
      return current?.status === "completed";
    }, 10000);

    const completed = (await h.app.store.tasks.get(task.id))!;
    assert.equal(completed.result?.outcome, "completed");
    assert.match(completed.objective, /用户确认的答案/);
    assert.match(completed.objective, /Markdown/);
    const session = await h.app.store.sessions.getByOwner(task.id);
    const run = session ? await h.app.store.runs.latest(session.id) : null;
    assert.ok(run);
  } finally {
    await h.close();
  }
});
