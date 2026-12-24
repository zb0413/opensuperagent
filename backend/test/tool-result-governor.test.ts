import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_TOOL_RESULT_LIMITS,
  ToolResultGovernor,
  duplicateNotice,
  formatToolError,
  isReadOnlyTool,
  isSubmitTool,
  resolveToolResultLimits,
  truncateResultText,
} from "../src/llm/tool-result-governor.js";

const limits = { ...DEFAULT_TOOL_RESULT_LIMITS };

function textResult(text: string) {
  return { content: [{ type: "text", text }], details: {} };
}

describe("truncateResultText", () => {
  it("returns short text unchanged", () => {
    const { text, truncated, originalChars } = truncateResultText(
      "hello",
      limits,
      "hint",
    );
    assert.equal(text, "hello");
    assert.equal(truncated, false);
    assert.equal(originalChars, 5);
  });

  it("keeps head and tail with a notice for long text", () => {
    const testLimits = { ...limits, maxResultChars: 1000 };
    const long = "a".repeat(800) + "MIDDLE" + "b".repeat(800);
    const { text, truncated, originalChars } = truncateResultText(
      long,
      testLimits,
      "Re-read with offset/limit.",
    );
    assert.equal(truncated, true);
    assert.equal(originalChars, long.length);
    // head = 60% of 1000, tail = 20% of 1000.
    assert.ok(text.startsWith("a".repeat(600)));
    assert.ok(text.includes("b".repeat(200)));
    assert.ok(text.includes("[truncated] Result is 1606 chars"));
    assert.ok(text.includes("Re-read with offset/limit."));
    assert.ok(!text.includes("MIDDLE"));
  });
});

describe("resolveToolResultLimits", () => {
  it("fills defaults and rejects degenerate ratios", () => {
    assert.deepEqual(resolveToolResultLimits(), DEFAULT_TOOL_RESULT_LIMITS);
    const merged = resolveToolResultLimits({ headRatio: 0.9, tailRatio: 0.4 });
    assert.equal(merged.headRatio, 0.6);
    assert.equal(merged.tailRatio, 0.2);
  });
});

describe("tool classification", () => {
  it("detects read-like and submit tools", () => {
    assert.ok(isReadOnlyTool("read"));
    assert.ok(isReadOnlyTool("cli", "_read"));
    assert.ok(isReadOnlyTool("mcp__srv__read"));
    assert.ok(!isReadOnlyTool("cli", "_write"));
    assert.ok(!isReadOnlyTool("bash"));
    assert.ok(isSubmitTool("cli", "_submit_result"));
    assert.ok(isSubmitTool("_submit_result"));
    assert.ok(!isSubmitTool("read"));
  });
});

describe("ToolResultGovernor", () => {
  it("does not truncate below the limit and caches identical reads", () => {
    const governor = new ToolResultGovernor(limits);
    const first = governor.govern({
      runId: "run-1",
      toolName: "read",
      args: { path: "src/a.ts", offset: 1 },
      result: textResult("file body"),
    });
    assert.equal(first.content[0]!.text, "file body");

    const second = governor.govern({
      runId: "run-1",
      toolName: "read",
      args: { path: "src/a.ts", offset: 1 },
      result: textResult("file body"),
    });
    assert.match(second.content[0]!.text!, /^\[duplicate-call\]/);
    assert.ok(second.content[0]!.text!.includes("file body"));
  });

  it("peekRead returns cached text before execution and refreshes LRU order", () => {
    const governor = new ToolResultGovernor(limits);
    governor.govern({
      runId: "run-1",
      toolName: "cli",
      commandName: "_osa_read",
      args: "_osa_read src/a.ts",
      result: textResult("cached body"),
    });
    assert.equal(
      governor.peekRead("run-1", "cli", "_osa_read src/a.ts", "_osa_read"),
      "cached body",
    );
    assert.equal(
      governor.peekRead("run-1", "cli", "_osa_read src/b.ts", "_osa_read"),
      undefined,
    );
    assert.equal(
      governor.peekRead("run-2", "cli", "_osa_read src/a.ts", "_osa_read"),
      undefined,
    );
    assert.equal(
      governor.peekRead("run-1", "bash", "ls", "bash"),
      undefined,
    );
    assert.match(duplicateNotice("cached body"), /^\[duplicate-call\]/);
  });

  it("does not dedupe different arguments", () => {
    const governor = new ToolResultGovernor(limits);
    governor.govern({
      runId: "run-1",
      toolName: "read",
      args: { path: "a.ts" },
      result: textResult("A"),
    });
    const other = governor.govern({
      runId: "run-1",
      toolName: "read",
      args: { path: "b.ts" },
      result: textResult("B"),
    });
    assert.equal(other.content[0]!.text, "B");
  });

  it("clears the cache after a mutating call", () => {
    const governor = new ToolResultGovernor(limits);
    governor.govern({
      runId: "run-1",
      toolName: "read",
      args: { path: "a.ts" },
      result: textResult("before"),
    });
    governor.govern({
      runId: "run-1",
      toolName: "edit",
      args: { path: "a.ts" },
      result: textResult("edited"),
    });
    const after = governor.govern({
      runId: "run-1",
      toolName: "read",
      args: { path: "a.ts" },
      result: textResult("after"),
    });
    assert.equal(after.content[0]!.text, "after");
  });

  it("isolates the cache per Run", () => {
    const governor = new ToolResultGovernor(limits);
    governor.govern({
      runId: "run-1",
      toolName: "read",
      args: { path: "a.ts" },
      result: textResult("r1"),
    });
    const other = governor.govern({
      runId: "run-2",
      toolName: "read",
      args: { path: "a.ts" },
      result: textResult("r2"),
    });
    assert.equal(other.content[0]!.text, "r2");
  });

  it("never truncates submit results", () => {
    const governor = new ToolResultGovernor({ ...limits, maxResultChars: 100 });
    const big = "x".repeat(5000);
    const result = governor.govern({
      runId: "run-1",
      toolName: "cli",
      commandName: "_submit_result",
      args: "--outcome completed",
      result: textResult(big),
    });
    assert.equal(result.content[0]!.text, big);
  });

  it("truncates over-long read results with a notice", () => {
    const governor = new ToolResultGovernor({ ...limits, maxResultChars: 1000 });
    const result = governor.govern({
      runId: "run-1",
      toolName: "read",
      args: { path: "big.txt" },
      result: textResult("a".repeat(3000)),
    });
    const text = result.content[0]!.text!;
    assert.ok(text.length < 3000);
    assert.match(text, /\[truncated\] Result is 3000 chars/);
    assert.match(text, /offset\/limit/);
  });

  it("respects the per-Run cache size (LRU eviction)", () => {
    const governor = new ToolResultGovernor({
      ...limits,
      dedupeCacheSize: 2,
    });
    for (const path of ["1.ts", "2.ts", "3.ts"]) {
      governor.govern({
        runId: "run-1",
        toolName: "read",
        args: { path },
        result: textResult(path),
      });
    }
    const evicted = governor.govern({
      runId: "run-1",
      toolName: "read",
      args: { path: "1.ts" },
      result: textResult("1.ts fresh"),
    });
    assert.equal(evicted.content[0]!.text, "1.ts fresh");
  });

  it("does not dedupe error results and does not throw on bad input", () => {
    const governor = new ToolResultGovernor(limits);
    const failing = governor.govern({
      runId: "run-1",
      toolName: "read",
      args: undefined,
      result: { content: [{ type: "text", text: "boom" }], isError: true },
    });
    assert.equal(failing.content[0]!.text, "boom");
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    const safe = governor.govern({
      runId: "run-1",
      toolName: "read",
      args: cyclic,
      result: textResult("ok"),
    });
    assert.equal(safe.content[0]!.text, "ok");
  });

  it("invalidateRun drops cached entries", () => {
    const governor = new ToolResultGovernor(limits);
    governor.govern({
      runId: "run-1",
      toolName: "read",
      args: { path: "a.ts" },
      result: textResult("cached"),
    });
    governor.invalidateRun("run-1");
    const fresh = governor.govern({
      runId: "run-1",
      toolName: "read",
      args: { path: "a.ts" },
      result: textResult("new"),
    });
    assert.equal(fresh.content[0]!.text, "new");
  });
});

describe("formatToolError", () => {
  it("adds a path hint for missing files", () => {
    const error = formatToolError(
      "read",
      { path: "missing.txt" },
      new Error("ENOENT: no such file or directory, open 'missing.txt'"),
    );
    assert.match(error.message, /^\[tool:read\] failed: ENOENT/);
    assert.match(error.message, /list the directory first/);
    assert.match(error.message, /Do not retry the exact same call/);
  });

  it("adds an args hint for invalid arguments", () => {
    const error = formatToolError("edit", { old: "x" }, new Error("Invalid tool arguments: missing --new"));
    assert.match(error.message, /Arguments were rejected/);
    assert.match(error.message, /received:/);
  });

  it("keeps the cause chain for Error inputs", () => {
    const cause = new Error("original");
    const error = formatToolError("bash", {}, cause);
    assert.equal((error as { cause?: unknown }).cause, cause);
  });

  it("handles non-Error rejections", () => {
    const error = formatToolError("bash", {}, "string failure");
    assert.match(error.message, /failed: string failure/);
  });
});
