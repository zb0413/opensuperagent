import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { AgentMemoryService } from "../src/memory/service.js";
import { buildDecisionBlock, rankDecisions } from "../src/memory/decision-memory.js";
import {
  buildPitfallBlock,
  errorFingerprint,
  rankPitfalls,
} from "../src/memory/pitfall-memory.js";
import { createMemoryRuntimeHooks } from "../src/memory/runtime-hooks.js";
import type { AgentMemoryRecord } from "../src/storage/repos/agent-memories.js";
import { temporaryStore } from "./helpers/harness.js";

function record(overrides: Partial<AgentMemoryRecord> = {}): AgentMemoryRecord {
  return {
    id: "mem_test",
    workspaceKey: "/p",
    key: "decision:topic",
    title: "Topic",
    content: "Decision",
    source: "test",
    kind: "decision",
    sessionId: null,
    runId: null,
    importance: 5,
    useCount: 0,
    lastUsedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("decision and pitfall memory", () => {
  it("ranks newer decisions first and keeps only the newest decision per topic", () => {
    const old = record({
      id: "old",
      key: "decision:stack",
      content: "Old choice",
      importance: 10,
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    const fresh = record({
      id: "fresh",
      key: "decision:stack",
      content: "New choice",
      importance: 1,
      updatedAt: "2026-12-01T00:00:00.000Z",
    });
    const other = record({
      id: "other",
      key: "decision:database",
      content: "Use Postgres",
      updatedAt: "2026-11-01T00:00:00.000Z",
    });

    assert.deepEqual(
      rankDecisions([old, fresh, other]).map((item) => item.id),
      ["fresh", "other"],
    );
    const block = buildDecisionBlock([old, fresh, other], { maxChars: 400 });
    assert.match(block, /## Active decisions/);
    assert.match(block, /New choice/);
    assert.doesNotMatch(block, /Old choice/);
  });

  it("normalizes errors and recalls matching pitfall resolutions", () => {
    assert.equal(
      errorFingerprint(
        "Cannot read /tmp/job-42/file.txt at 2026-12-14 12:34:56",
        "fs.readFile",
      ),
      "fs-readfile-read",
    );
    const pitfall = record({
      id: "pitfall-1",
      kind: "pitfall",
      key: "pitfall:fs-readfile-read",
      title: "Read failed",
      content: "Error: Cannot read file\nResolution: Use existsSync before read",
    });
    const unrelated = record({
      id: "pitfall-2",
      kind: "pitfall",
      key: "pitfall:network",
      title: "Network",
      content: "Retry after a short backoff",
    });
    const ranked = rankPitfalls([pitfall, unrelated], {
      error: "Cannot read /tmp/job-42/file.txt",
      toolName: "fs.readFile",
    });
    assert.deepEqual(ranked.map((item) => item.id), ["pitfall-1"]);
    assert.match(buildPitfallBlock(ranked), /Use existsSync before read/);
  });

  it("deduplicates pitfall injections and carries them into the next startup block", async () => {
    const pitfall = record({
      id: "pitfall-1",
      kind: "pitfall",
      key: "pitfall:bash-install",
      title: "Install failed",
      content: "Error: missing dependency\nResolution: Install it first",
    });
    const service = {
      buildDecisionBlock: async () => "## Active decisions\n- [stack] Use TypeScript",
      recallPitfalls: async () => [pitfall],
    } as unknown as AgentMemoryService;
    const hooks = createMemoryRuntimeHooks({
      service,
      workspaceKey: "/p",
      getRunId: () => "run-1",
    });

    hooks.beginRun("run-1");
    const first = await hooks.onToolError({
      toolName: "bash",
      errorText: "missing dependency",
      runId: "run-1",
    });
    assert.match(first, /## Relevant pitfalls/);
    assert.equal(
      await hooks.onToolError({
        toolName: "bash",
        errorText: "missing dependency",
        runId: "run-1",
      }),
      "",
    );
    assert.equal(
      await hooks.onToolError({
        toolName: "memory_save",
        errorText: "missing dependency",
        runId: "run-1",
      }),
      "",
    );

    const startup = await hooks.buildStartupBlock();
    assert.match(startup, /## Active decisions/);
    assert.match(startup, /## Relevant pitfalls/);
    assert.equal(hooks.consumePendingPitfallBlock(), "");
  });

  it("stores decisions and pitfalls with kinds and invalidates the decision cache", async () => {
    const h = await temporaryStore();
    try {
      const service = new AgentMemoryService(h.store.agentMemories);
      const decision = await service.saveDecision({
        workspaceKey: "/classified",
        topic: "runtime",
        decision: "Use Pi by default",
        rationale: "Pizza is legacy",
      });
      assert.equal(decision.kind, "decision");
      assert.match(decision.key, /^decision:/);
      assert.match(await service.buildDecisionBlock({ workspaceKey: "/classified" }), /Use Pi by default/);

      await service.saveDecision({
        workspaceKey: "/classified",
        topic: "runtime",
        decision: "Use Pizza by default",
      });
      const updated = await service.buildDecisionBlock({ workspaceKey: "/classified" });
      assert.match(updated, /Use Pizza by default/);
      assert.doesNotMatch(updated, /Use Pi by default/);

      const pitfall = await service.savePitfall({
        workspaceKey: "/classified",
        toolName: "bash",
        error: "Command failed: missing dependency alpha-42",
        resolution: "Install alpha first",
      });
      assert.equal(pitfall.kind, "pitfall");
      const recalled = await service.recallPitfalls({
        workspaceKey: "/classified",
        error: "missing dependency",
        toolName: "bash",
      });
      assert.ok(recalled.some((item) => item.id === pitfall.id));
    } finally {
      await h.close();
    }
  });
});
