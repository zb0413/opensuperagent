import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { AgentMemoryService, MemoryError } from "../src/memory/service.js";
import {
  MEMORY_CHAT_TOOLS,
  executeMemoryTool,
  sanitizeMemoryToolArgs,
  sanitizeMemoryToolResult,
} from "../src/memory/tools.js";
import { normalizeWorkspaceKey } from "../src/memory/workspace.js";
import { temporaryStore } from "./helpers/harness.js";

describe("agent memory", () => {
  it("normalizes workspace keys", () => {
    const key = normalizeWorkspaceKey("/Proj/Sub/");
    assert.equal(key.includes("\\"), false);
    assert.equal(key.endsWith("/"), false);
    if (process.platform === "win32") assert.equal(key, key.toLowerCase());
  });

  it("validates, redacts, ranks, and builds prompt blocks", async () => {
    const h = await temporaryStore();
    const service = new AgentMemoryService(
      h.store.agentMemories,
      (value) => value.replaceAll("secret-42", "[redacted]"),
    );
    try {
      await service.save({
        workspaceKey: "/proj",
        key: "db",
        title: "Database",
        content: "Use secret-42 only in staging",
        importance: 9,
      });
      await service.save({
        workspaceKey: "/proj",
        key: "minor",
        title: "Minor",
        content: "Low priority note",
        importance: 1,
      });

      assert.deepEqual(await service.listWorkspaces(), [
        { workspaceKey: "/proj", count: 2 },
      ]);

      const ranked = await service.recall({ workspaceKey: "/proj", limit: 10 });
      assert.equal(ranked[0]?.key, "db");
      assert.match(ranked[0]!.content, /\[redacted\]/);
      assert.equal(ranked[0]!.content.includes("secret-42"), false);

      const filtered = await service.recall({
        workspaceKey: "/proj",
        query: "database",
      });
      assert.deepEqual(
        filtered.map((record) => record.key),
        ["db"],
      );

      const block = await service.buildPromptBlock({
        workspaceKey: "/proj",
        maxChars: 400,
      });
      assert.match(block, /Workspace memory/);
      assert.match(block, /\[db\]/);

      assert.equal(await service.remove({ workspaceKey: "/proj", key: "db" }), true);
      const remaining = await service.recall({ workspaceKey: "/proj" });
      assert.equal(remaining.some((record) => record.key === "db"), false);
    } finally {
      await h.close();
    }
  });

  it("executes shared memory tools and keeps logs free of content", async () => {
    const h = await temporaryStore();
    const service = new AgentMemoryService(h.store.agentMemories);
    const context = {
      service,
      workspaceKey: "/tools",
      sessionId: "session_1",
      runId: "run_1",
    };
    try {
      assert.ok(
        MEMORY_CHAT_TOOLS.some((tool) => tool.function.name === "memory_save"),
      );

      const saved = await executeMemoryTool({
        ...context,
        name: "memory_save",
        args: {
          key: "fact",
          title: "Fact",
          content: "Agent wrote this",
          importance: 6,
        },
      });
      assert.equal(saved.details.result.ok, true);
      assert.equal(
        (await h.store.agentMemories.getByKey("/tools", "fact"))?.content,
        "Agent wrote this",
      );

      const recalled = await executeMemoryTool({
        ...context,
        name: "memory_recall",
        args: { query: "fact" },
      });
      assert.deepEqual(recalled.details.result, { ok: true, count: 1 });
      assert.match(recalled.content[0]!.text, /Agent wrote this/);

      const deleted = await executeMemoryTool({
        ...context,
        name: "memory_delete",
        args: { key: "fact" },
      });
      assert.deepEqual(deleted.details.result, { ok: true });
      assert.equal(await h.store.agentMemories.getByKey("/tools", "fact"), null);

      const loggedResult = sanitizeMemoryToolResult("memory_recall", {
        ok: true,
        count: 1,
        content: "Agent wrote this",
      }) as Record<string, unknown>;
      assert.equal(loggedResult.contentOmitted, true);
      assert.equal("content" in loggedResult, false);

      const loggedArgs = sanitizeMemoryToolArgs("memory_save", {
        key: "fact",
        content: "Agent wrote this",
      }) as Record<string, unknown>;
      assert.equal(loggedArgs.contentOmitted, true);
      assert.equal("content" in loggedArgs, false);
    } finally {
      await h.close();
    }
  });

  it("lists, creates and updates memories with workspace isolation", async () => {
    const h = await temporaryStore();
    const service = new AgentMemoryService(
      h.store.agentMemories,
      (value) => value.replaceAll("secret-42", "[redacted]"),
    );
    try {
      const first = await service.create({
        workspaceKey: "/manage",
        key: "deploy",
        title: "Deploy notes",
        content: "Use secret-42 for staging",
        importance: 8,
      });
      for (let index = 0; index < 12; index += 1) {
        await service.create({
          workspaceKey: "/manage",
          key: `note-${index}`,
          title: `Note ${index}`,
          content: `Persistent note ${index}`,
          importance: 3,
        });
      }

      const listed = await service.list({ workspaceKey: "/manage" });
      assert.equal(listed.length, 13);
      assert.equal(listed.find((record) => record.key === "deploy")?.content.includes("secret-42"), false);
      assert.equal(listed[0]?.key, "deploy");
      assert.deepEqual(await service.list({ workspaceKey: "/other" }), []);

      const updated = await service.update({
        workspaceKey: "/manage",
        id: first.id,
        key: "deploy-v2",
        title: "Updated deploy notes",
        content: "Staging only",
        importance: 2,
      });
      assert.equal(updated?.key, "deploy-v2");
      assert.equal(updated?.title, "Updated deploy notes");
      assert.equal(updated?.importance, 2);
      assert.equal((await service.list({ workspaceKey: "/manage" })).length, 13);

      assert.equal(
        await service.update({
          workspaceKey: "/other",
          id: first.id,
          title: "Should not apply",
        }),
        null,
      );

      await assert.rejects(
        () =>
          service.update({
            workspaceKey: "/manage",
            id: first.id,
            key: "note-0",
          }),
        (error: unknown) => error instanceof MemoryError && error.status === 409,
      );
      await assert.rejects(
        () =>
          service.create({
            workspaceKey: "/manage",
            key: "note-0",
            content: "Duplicate key",
          }),
        (error: unknown) => error instanceof MemoryError && error.status === 409,
      );

      assert.equal(
        await service.remove({ workspaceKey: "/manage", id: first.id }),
        true,
      );
      assert.equal((await service.list({ workspaceKey: "/manage" })).length, 12);
    } finally {
      await h.close();
    }
  });

  it("stores and filters by memory kind without changing generic recall", async () => {
    const h = await temporaryStore();
    try {
      const service = new AgentMemoryService(h.store.agentMemories);
      await service.save({
        workspaceKey: "/kinds",
        key: "fact-1",
        content: "A durable workspace fact",
      });
      await service.saveDecision({
        workspaceKey: "/kinds",
        topic: "runtime",
        decision: "Use Pi by default",
      });

      const facts = await service.recall({ workspaceKey: "/kinds", kind: "fact" });
      assert.deepEqual(facts.map((record) => record.key), ["fact-1"]);
      const decisions = await service.recall({
        workspaceKey: "/kinds",
        kind: "decision",
      });
      assert.equal(decisions[0]?.kind, "decision");
      assert.equal((await service.recall({ workspaceKey: "/kinds" })).length, 2);
    } finally {
      await h.close();
    }
  });
});
