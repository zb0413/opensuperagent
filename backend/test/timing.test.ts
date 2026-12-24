import assert from "node:assert/strict";
import { it } from "node:test";
import type { JournalEvent } from "../src/events/bus.js";
import type { Run, Task } from "../src/types.js";
import {
  computeChainTiming,
  computeTaskTiming,
  formatDuration,
} from "../src/tasks/timing.js";

function event(
  id: string,
  kind: string,
  at: string,
  summary = kind,
  payload: unknown = {},
): JournalEvent {
  return { id, scope: "task_1", kind, summary, payload, createdAt: at };
}

function task(overrides: Partial<Task> = {}): Task {
  return {
    id: "task_1",
    ownerId: "owner",
    objective: "test",
    definition: { id: "dev-triage", description: "", systemPrompt: "", tools: [], skills: [] },
    originTriggerId: "trg_1",
    workspacePath: "/tmp/ws",
    status: "completed",
    result: null,
    createdAt: "2026-12-21T03:15:35.000Z",
    updatedAt: "2026-12-22T06:58:18.000Z",
    ...overrides,
  } as Task;
}

function run(id: string, from: string, to: string): Run {
  return {
    id,
    sessionId: "sess_1",
    status: "completed",
    inputTokens: 1000,
    outputTokens: 200,
    createdAt: from,
    updatedAt: to,
  };
}

it("separates model wait, human wait and tool errors deterministically", () => {
  const events: JournalEvent[] = [
    event("e1", "prompt", "2026-12-21T03:15:35.100Z"),
    event("e2", "tool", "2026-12-21T03:15:40.100Z", "read"),
    event("e3", "tool_result", "2026-12-21T03:15:40.200Z", "read → ...", { isError: true }),
    event("e4", "assistant", "2026-12-21T03:15:50.200Z", "done"),
    event("e5", "_submit_result", "2026-12-21T03:15:50.300Z"),
    event("e6", "run_completed", "2026-12-21T03:15:50.400Z"),
    event("e7", "answers.submitted", "2026-12-22T06:43:44.800Z"),
    event("e8", "prompt", "2026-12-22T06:43:45.000Z"),
    event("e9", "tool", "2026-12-22T06:49:33.000Z", "memory_recall"),
    event("e10", "run_completed", "2026-12-22T06:58:18.000Z"),
  ];
  const runs: Run[] = [
    run("run_1", "2026-12-21T03:15:35.000Z", "2026-12-21T03:15:50.400Z"),
    run("run_2", "2026-12-22T06:43:44.900Z", "2026-12-22T06:58:18.000Z"),
  ];
  const stats = computeTaskTiming(task(), events, runs);

  assert.equal(stats.toolCalls, 2);
  assert.equal(stats.toolErrors, 1);
  assert.deepEqual(stats.toolBreakdown, { read: 1, memory_recall: 1 });
  assert.equal(stats.runs.length, 2);
  assert.equal(stats.modelWaitSeconds, 5 + 10 + 348);
  assert.equal(stats.humanWaitSeconds, 98874.4);
  assert.ok(stats.nonRunSeconds > stats.humanWaitSeconds);
  assert.equal(stats.biggestGaps[0]?.classification, "human_wait");
  assert.equal(stats.biggestGaps[0]?.seconds, 98874.4);
});

it("aggregates a trace chain without double counting wall-clock span", () => {
  const stats = computeChainTiming("task_2", "task_trace", "trace", [
    {
      taskId: "task_1",
      status: "completed",
      workerId: "dev-triage",
      createdAt: "2026-12-22T06:00:00.000Z",
      updatedAt: "2026-12-22T06:01:00.000Z",
      totalSeconds: 60,
      runSeconds: 50,
      nonRunSeconds: 10,
      humanWaitSeconds: 0,
      modelWaitSeconds: 40,
      toolCalls: 3,
      toolErrors: 0,
      toolBreakdown: {},
      runs: [],
      biggestGaps: [],
    },
    {
      taskId: "task_2",
      status: "completed",
      workerId: "backend",
      createdAt: "2026-12-22T06:00:30.000Z",
      updatedAt: "2026-12-22T06:02:00.000Z",
      totalSeconds: 90,
      runSeconds: 80,
      nonRunSeconds: 10,
      humanWaitSeconds: 5,
      modelWaitSeconds: 60,
      toolCalls: 5,
      toolErrors: 1,
      toolBreakdown: {},
      runs: [],
      biggestGaps: [],
    },
  ]);
  assert.equal(stats.scope, "trace");
  assert.equal(stats.taskCount, 2);
  assert.equal(stats.totalSeconds, 120);
  assert.equal(stats.sumTaskSeconds, 150);
  assert.equal(stats.modelWaitSeconds, 100);
  assert.equal(stats.humanWaitSeconds, 5);
  assert.equal(stats.toolCalls, 8);
  assert.equal(stats.toolErrors, 1);
  assert.equal(formatDuration(98874.4), "27h27m54s");
  assert.equal(formatDuration(98763.37), "27h26m03s");
  assert.equal(formatDuration(95.25), "1m35s");
});
