import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { it } from "node:test";
import { temporaryApp } from "./helpers/harness.js";
import { readTriggerPayload } from "../src/ingress/text.js";
import { validateResult } from "../src/worker/commands.js";

process.env.DEFAULT_AGENT_TYPE ??= "pizza";

it("accepts artifactPath/copyArtifactsFrom in _submit_result handoff directives", () => {
  const valid = validateResult({
    outcome: "completed",
    notice: "forwarded",
    summary: "ok",
    handoff: {
      targetDefinition: "frontend",
      objective: "T-12：日程新建/编辑表单",
      artifactPath: "docs/development-tasks.md",
      copyArtifactsFrom: "task_source",
      autoDispatch: true,
      relationKind: "handoff",
    },
  });
  const handoff = valid.handoff as Record<string, unknown>;
  assert.equal(handoff.artifactPath, "docs/development-tasks.md");
  assert.equal(handoff.copyArtifactsFrom, "task_source");

  assert.throws(
    () =>
      validateResult({
        outcome: "completed",
        notice: "x",
        summary: "y",
        handoff: { artifactPath: 123 },
      }),
    /must be string/,
  );
  assert.throws(
    () =>
      validateResult({
        outcome: "completed",
        notice: "x",
        summary: "y",
        handoff: { unknownKey: "nope" },
      }),
    /not allowed/,
  );
});

it("materializes a directive artifactPath and keeps the downstream objective short", async () => {
  const h = await temporaryApp();
  try {
    const trigger = (await h.app.submitConsole({ text: "build checklist" })).trigger;
    const started = await h.app.routerTools.startTask({
      sessionId: "router",
      toolCallId: "ref-source",
      runId: "ref-source",
      triggerIds: [trigger.id],
      definition: "docs",
      objective: "build checklist",
    });
    const source = (await h.app.store.tasks.get(started.taskId))!;
    // Larger than MAX_HANDOFF_INLINE_BYTES (32KB) so it goes to a blob file
    // instead of being inlined into the objective.
    const checklist = "# Development tasks\n\nT-12 form\n".repeat(2000);
    const dir = join(source.workspacePath, "docs");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "development-tasks.md"), checklist);
    await h.app.store.tasks.complete(source.id, ["pending", "active"], "completed", {
      outcome: "completed",
      notice: "done",
      summary: "done",
    });

    const result = await h.app.handoffService.requestHandoff({
      sourceTaskId: source.id,
      initiatedBy: "worker",
      targetDefinition: "frontend",
      objective: "T-12：日程新建/编辑表单（详见 docs/development-tasks.md）",
      artifactPath: "docs/development-tasks.md",
      autoDispatch: true,
      relationKind: "handoff",
    });
    const handoffTrigger = (await h.app.store.triggers.get(result.triggerId))!;
    const payload = readTriggerPayload(h.app.paths, handoffTrigger);
    const handoff = payload?.handoff as Record<string, unknown>;
    assert.ok(handoff.artifactPath, "trigger payload should carry a blob path");
    assert.ok(!String(payload?.text).includes(checklist.slice(0, 80)));

    // The router adopts the reserved task and materializes the handoff document.
    const child = await h.app.routerTools.startTask({
      sessionId: "router",
      toolCallId: "ref-child",
      runId: "ref-child",
      triggerIds: [handoffTrigger.id],
      definition: "frontend",
      objective: String(payload?.text),
      sourceTaskId: source.id,
      parentTaskId: source.id,
      traceId: source.traceId,
      handoffArtifactPath: typeof handoff.artifactPath === "string" ? handoff.artifactPath : null,
    });
    const childTask = (await h.app.store.tasks.get(child.taskId))!;
    const materialized = join(childTask.workspacePath, "docs", "handoff-requirements.md");
    assert.ok(existsSync(materialized));
    assert.equal(readFileSync(materialized, "utf8"), checklist);
    assert.doesNotMatch(childTask.objective, /T-12 form/);
  } finally {
    await h.close();
  }
});
