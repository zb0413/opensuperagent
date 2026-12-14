import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { resolveAgentType } from "../src/agent-type.js";
import {
  QUESTION_HINT,
  RESULT_SCHEMA,
  validateResult,
} from "../src/worker/commands.js";
import { AgentMemoryService } from "../src/memory/service.js";
import { piHarness } from "./helpers/pi.js";
import { setFixtureTeams, temporaryStore } from "./helpers/harness.js";

describe("Pi agent type", () => {
  it("resolves worker overrides over the supervisor default", () => {
    assert.equal(resolveAgentType({}, "pi"), "pi");
    assert.equal(resolveAgentType({ agent_type: "pizza" }, "pi"), "pizza");
    assert.equal(resolveAgentType({ agent_type: "pi" }, "pizza"), "pi");
    assert.throws(() => resolveAgentType({ agent_type: "bad" as never }, "pizza"), /agent_type/);
  });

  it("shares the structured submit-result schema with Pizza", () => {
    assert.deepEqual(
      validateResult({
        outcome: "completed",
        notice: "Done",
        summary: "All checks passed",
      }),
      { outcome: "completed", notice: "Done", summary: "All checks passed" },
    );
    assert.throws(
      () => validateResult({ outcome: "bad", notice: "x", summary: "y" }),
      /_submit_result/,
    );
    assert.equal((RESULT_SCHEMA as { required: string[] }).required.length, 3);
    assert.match(QUESTION_HINT, /needs_input/);
    assert.match(QUESTION_HINT, /single or multi/);
    assert.doesNotThrow(() =>
      validateResult({
        outcome: "needs_input",
        notice: "Need input",
        summary: "Need input",
        questions: [{ type: "text", prompt: "Explain" }],
      }),
    );
  });

  it("records Pi run receipts for recovery", async () => {
    const h = await temporaryStore();
    try {
      await h.store.agentReceipts.begin("run_pi", "session_pi", "pi");
      await h.store.agentReceipts.finish("run_pi", "aborted");
      const receipt = await h.store.agentReceipts.get("run_pi");
      assert.equal(receipt?.agentType, "pi");
      assert.equal(receipt?.status, "aborted");
      writeFileSync(join(h.dir, "probe"), "ok");
    } finally {
      await h.close();
    }
  });

  it("runs the embedded Pi Agent with structured result submission", async () => {
    const h = await piHarness();
    try {
      const id = await h.task();
      await h.app.workerLoop.tick(id);
      assert.equal(h.app.engineMode, "pi");
      assert.ok(h.requests.length >= 1);
      const toolNames = h.requests[0].tools.map(
        (tool: any) => tool.function?.name,
      );
      assert.ok(
        toolNames.includes("_submit_result") ||
          JSON.stringify(h.requests[0]).includes("_submit_result"),
        `expected Pi request to include _submit_result tool, got ${toolNames.join(", ")}`,
      );
      const events = await h.app.events.list(id);
      assert.ok(events.some((e) => e.kind === "prompt"));
      assert.ok(
        events.some(
          (e) => e.kind === "tool_result" && e.summary.includes("_submit_result"),
        ),
      );
      assert.equal((await h.app.store.tasks.get(id))?.status, "completed");
      const incomplete = await h.app.store.runs.listIncomplete();
      assert.equal(
        (await h.app.store.agentReceipts.get(incomplete[0]?.id ?? ""))?.status ?? "completed",
        "completed",
      );
    } finally {
      await h.close();
    }
  });

  it("exposes memory tools and injects workspace memories into prompts", async () => {
    const h = await piHarness();
    try {
      const id = await h.task();
      const task = (await h.app.store.tasks.get(id))!;
      const memory = new AgentMemoryService(h.app.store.agentMemories);
      await memory.save({
        workspaceKey: task.workspacePath,
        key: "pi.memory",
        title: "Pi memory",
        content: "Pi workspace remembers the staging URL",
        source: "test",
        importance: 8,
      });
      await memory.saveDecision({
        workspaceKey: task.workspacePath,
        topic: "runtime",
        decision: "Pi keeps the staging URL",
      });

      await h.app.workerLoop.tick(id);
      assert.ok(h.requests.length >= 1);
      const toolNames = h.requests[0].tools.map(
        (tool: any) => tool.function?.name,
      );
      assert.ok(toolNames.includes("memory_save"));
      assert.ok(toolNames.includes("memory_recall"));
      assert.ok(toolNames.includes("memory_delete"));
      assert.ok(toolNames.includes("memory_decision_save"));
      assert.ok(toolNames.includes("memory_pitfall_save"));
      assert.match(
        JSON.stringify(h.requests[0].messages),
        /## Active decisions/,
      );
      assert.match(
        JSON.stringify(h.requests[0].messages),
        /Pi keeps the staging URL/,
      );
      assert.match(
        JSON.stringify(h.requests[0].messages),
        /Use memory_recall at the start of a task/,
      );
      assert.match(
        JSON.stringify(h.requests[0].messages),
        /Use memory_save when the user confirms/,
      );
      assert.match(
        JSON.stringify(h.requests[0].messages),
        /Pi workspace remembers the staging URL/,
      );
      assert.match(
        JSON.stringify(h.requests[0].messages),
        /Workspace memory/,
      );
    } finally {
      await h.close();
    }
  });

  it("honors the configured per-Run model-call budget", async () => {
    const h = await piHarness((config) => {
      setFixtureTeams(config, ["coding"]);
      config.worker.max_calls = 1;
    });
    try {
      const id = await h.task();
      await assert.rejects(
        h.app.workerLoop.tick(id),
        /Model call budget exceeded \(1\)/,
      );
    } finally {
      await h.close();
    }
  });

  it("keeps already submitted work when the budget is exhausted after result submission", async () => {
    const h = await piHarness((config) => {
      setFixtureTeams(config, ["coding"]);
      config.worker.max_calls = 1;
    });
    try {
      const id = await h.task();
      const task = (await h.app.store.tasks.get(id))!;
      writeFileSync(
        join(task.workspacePath, "pi-findings.md"),
        "Pi work completed before budget exhaustion",
      );
      await assert.rejects(h.app.workerLoop.tick(id), /budget exceeded/);
      const settled = (await h.app.store.tasks.get(id))!;
      assert.equal(settled.status, "completed");
      assert.ok(settled.result);
      assert.equal(
        readFileSync(join(settled.workspacePath, "pi-findings.md"), "utf8"),
        "Pi work completed before budget exhaustion",
      );
    } finally {
      await h.close();
    }
  });
});
