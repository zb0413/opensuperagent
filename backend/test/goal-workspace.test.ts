import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";
import { importSeed } from "../src/catalog/index.js";
import { EventBus } from "../src/events/bus.js";
import {
  GoalWorkspaceService,
  GoalWorkspaceError,
} from "../src/execution/goal-workspace.js";
import { DataPaths } from "../src/paths.js";
import type { TaskResult, TaskStatus } from "../src/types.js";
import { temporaryStore } from "./helpers/harness.js";

process.env.DEFAULT_AGENT_TYPE ??= "pizza";

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 20000,
  });
}

const IDENTITY = [
  "-c",
  "user.name=Test",
  "-c",
  "user.email=test@local",
  "-c",
  "commit.gpgSign=false",
];

function result(outcome: "completed" | "failed"): TaskResult {
  return { outcome, notice: "done", summary: "done" };
}

async function setup() {
  const h = await temporaryStore();
  await importSeed(h.store, resolve("teams/developer"));
  const definition = (await h.store.catalog.getDefinition("plan"))!;
  const paths = new DataPaths(h.dir);
  const events = new EventBus(h.store);
  const service = new GoalWorkspaceService({
    store: h.store,
    paths,
    events,
  });
  const makeTask = (extra: {
    parentTaskId?: string;
    sourceTaskId?: string;
    traceId?: string;
  } = {}) =>
    h.store.tasks.insert({
      ownerId: "owner",
      objective: "goal",
      definition,
      originTriggerId: "fixture",
      workspacePath: "pending",
      ...extra,
    });
  const complete = async (
    taskId: string,
    status: Extract<TaskStatus, "completed" | "failed">,
  ) => {
    await h.store.tasks.complete(taskId, ["pending"], status, result(status));
  };
  return { ...h, definition, paths, events, service, makeTask, complete };
}

describe("goal workspaces", () => {
  it("keeps the default workspace under git and commits on success", async () => {
    const h = await setup();
    try {
      const task = await h.makeTask();
      const prepared = await h.service.prepare({
        taskId: task.id,
        traceId: task.traceId,
        workspacePath: h.paths.workspace(task.id),
      });
      assert.equal(prepared.workspacePath, h.paths.workspace(task.id));
      assert.ok(existsSync(join(prepared.workspacePath, ".git")));
      assert.equal(h.service.readMeta(task.id)?.mode, "default");

      writeFileSync(join(prepared.workspacePath, "notes.md"), "done");
      await h.complete(task.id, "completed");
      await h.service.finalize(task.id, "completed");

      const meta = h.service.readMeta(task.id)!;
      assert.equal(meta.state, "committed");
      assert.equal(git(prepared.workspacePath, "status", "--porcelain").trim(), "");
    } finally {
      await h.close();
    }
  });

  it("creates the working directory, initializes git and adds a worktree", async () => {
    const h = await setup();
    try {
      const sourceDir = join(h.dir, "projects", "alpha");
      const task = await h.makeTask();
      const prepared = await h.service.prepare({
        taskId: task.id,
        traceId: task.traceId,
        workspacePath: h.paths.workspace(task.id),
        workingDir: sourceDir,
      });

      assert.ok(existsSync(join(sourceDir, ".git")));
      assert.ok(git(sourceDir, "rev-parse", "HEAD").trim());
      assert.equal(prepared.branch, `goal/${task.id}`);
      assert.equal(prepared.workspacePath, join(h.paths.workspace(task.id), "repo"));
      assert.ok(existsSync(join(prepared.workspacePath, ".git")));
      const meta = h.service.readMeta(task.id)!;
      assert.equal(meta.mode, "worktree");
      assert.equal(meta.state, "pending");
    } finally {
      await h.close();
    }
  });

  it("adopts an existing plain directory with an initial commit", async () => {
    const h = await setup();
    try {
      const sourceDir = join(h.dir, "projects", "beta");
      mkdirSync(sourceDir, { recursive: true });
      writeFileSync(join(sourceDir, "app.txt"), "v1");

      const task = await h.makeTask();
      const prepared = await h.service.prepare({
        taskId: task.id,
        traceId: task.traceId,
        workspacePath: h.paths.workspace(task.id),
        workingDir: sourceDir,
      });

      assert.equal(git(sourceDir, "show", "HEAD:app.txt").trim(), "v1");
      assert.equal(
        readFileSync(join(prepared.workspacePath, "app.txt"), "utf8"),
        "v1",
      );
    } finally {
      await h.close();
    }
  });

  it("reuses an existing repository as the worktree source", async () => {
    const h = await setup();
    try {
      const sourceDir = join(h.dir, "projects", "gamma");
      mkdirSync(sourceDir, { recursive: true });
      git(sourceDir, "init");
      writeFileSync(join(sourceDir, "app.txt"), "v1");
      git(sourceDir, ...IDENTITY, "add", "-A");
      git(sourceDir, ...IDENTITY, "commit", "-m", "seed");
      const head = git(sourceDir, "rev-parse", "HEAD").trim();

      const task = await h.makeTask();
      const prepared = await h.service.prepare({
        taskId: task.id,
        traceId: task.traceId,
        workspacePath: h.paths.workspace(task.id),
        workingDir: sourceDir,
      });

      assert.equal(git(sourceDir, "rev-parse", "HEAD").trim(), head);
      assert.equal(prepared.branch, `goal/${task.id}`);
    } finally {
      await h.close();
    }
  });

  it("merges worktree changes back into the working directory on success", async () => {
    const h = await setup();
    try {
      const sourceDir = join(h.dir, "projects", "delta");
      mkdirSync(sourceDir, { recursive: true });
      writeFileSync(join(sourceDir, "app.txt"), "v1");

      const task = await h.makeTask();
      const prepared = await h.service.prepare({
        taskId: task.id,
        traceId: task.traceId,
        workspacePath: h.paths.workspace(task.id),
        workingDir: sourceDir,
      });
      writeFileSync(join(prepared.workspacePath, "app.txt"), "v2");

      await h.complete(task.id, "completed");
      await h.service.finalize(task.id, "completed");

      assert.equal(readFileSync(join(sourceDir, "app.txt"), "utf8"), "v2");
      const meta = h.service.readMeta(task.id)!;
      assert.equal(meta.state, "merged");
      assert.match(git(sourceDir, "log", "-1", "--format=%s"), /Merge goal/);
    } finally {
      await h.close();
    }
  });

  it("keeps the branch and worktree when the goal fails", async () => {
    const h = await setup();
    try {
      const sourceDir = join(h.dir, "projects", "epsilon");
      mkdirSync(sourceDir, { recursive: true });
      writeFileSync(join(sourceDir, "app.txt"), "v1");

      const task = await h.makeTask();
      const prepared = await h.service.prepare({
        taskId: task.id,
        traceId: task.traceId,
        workspacePath: h.paths.workspace(task.id),
        workingDir: sourceDir,
      });
      writeFileSync(join(prepared.workspacePath, "app.txt"), "v2");

      await h.complete(task.id, "failed");
      await h.service.finalize(task.id, "failed");

      assert.equal(readFileSync(join(sourceDir, "app.txt"), "utf8"), "v1");
      assert.ok(existsSync(prepared.workspacePath));
      const meta = h.service.readMeta(task.id)!;
      assert.equal(meta.state, "pending");
      assert.match(meta.detail ?? "", /not merged/);
    } finally {
      await h.close();
    }
  });

  it("keeps the worktree and reports conflicts instead of overwriting", async () => {
    const h = await setup();
    try {
      const sourceDir = join(h.dir, "projects", "zeta");
      mkdirSync(sourceDir, { recursive: true });
      writeFileSync(join(sourceDir, "app.txt"), "v1");

      const task = await h.makeTask();
      const prepared = await h.service.prepare({
        taskId: task.id,
        traceId: task.traceId,
        workspacePath: h.paths.workspace(task.id),
        workingDir: sourceDir,
      });
      writeFileSync(join(prepared.workspacePath, "app.txt"), "v2");

      writeFileSync(join(sourceDir, "app.txt"), "v3");
      git(sourceDir, ...IDENTITY, "add", "-A");
      git(sourceDir, ...IDENTITY, "commit", "-m", "source change");

      await h.complete(task.id, "completed");
      await h.service.finalize(task.id, "completed");

      assert.equal(readFileSync(join(sourceDir, "app.txt"), "utf8"), "v3");
      assert.ok(existsSync(prepared.workspacePath));
      const meta = h.service.readMeta(task.id)!;
      assert.equal(meta.state, "conflict");
    } finally {
      await h.close();
    }
  });

  it("blocks the merge when the source directory is dirty", async () => {
    const h = await setup();
    try {
      const sourceDir = join(h.dir, "projects", "eta");
      mkdirSync(sourceDir, { recursive: true });
      writeFileSync(join(sourceDir, "app.txt"), "v1");

      const task = await h.makeTask();
      const prepared = await h.service.prepare({
        taskId: task.id,
        traceId: task.traceId,
        workspacePath: h.paths.workspace(task.id),
        workingDir: sourceDir,
      });
      writeFileSync(join(prepared.workspacePath, "app.txt"), "v2");
      writeFileSync(join(sourceDir, "app.txt"), "dirty");

      await h.complete(task.id, "completed");
      await h.service.finalize(task.id, "completed");

      assert.equal(readFileSync(join(sourceDir, "app.txt"), "utf8"), "dirty");
      const meta = h.service.readMeta(task.id)!;
      assert.equal(meta.state, "blocked");
    } finally {
      await h.close();
    }
  });

  it("handoff children inherit the parent worktree", async () => {
    const h = await setup();
    try {
      const sourceDir = join(h.dir, "projects", "theta");
      const parent = await h.makeTask();
      const prepared = await h.service.prepare({
        taskId: parent.id,
        traceId: parent.traceId,
        workspacePath: h.paths.workspace(parent.id),
        workingDir: sourceDir,
      });

      const child = await h.makeTask({
        parentTaskId: parent.id,
        sourceTaskId: parent.id,
        traceId: parent.traceId,
      });
      const inherited = await h.service.prepare({
        taskId: child.id,
        traceId: child.traceId,
        workspacePath: h.paths.workspace(child.id),
        parentTaskId: parent.id,
        sourceTaskId: parent.id,
      });

      assert.equal(inherited.workspacePath, prepared.workspacePath);
      assert.equal(inherited.branch, prepared.branch);
      assert.equal(h.service.readMeta(child.id)?.rootTaskId, parent.id);
    } finally {
      await h.close();
    }
  });

  it("handoff children inherit the main task's default workspace", async () => {
    const h = await setup();
    try {
      const main = await h.makeTask();
      const prepared = await h.service.prepare({
        taskId: main.id,
        traceId: main.traceId,
        workspacePath: h.paths.workspace(main.id),
      });

      const child = await h.makeTask({
        parentTaskId: main.id,
        sourceTaskId: main.id,
        traceId: main.traceId,
      });
      const inherited = await h.service.prepare({
        taskId: child.id,
        traceId: child.traceId,
        workspacePath: h.paths.workspace(child.id),
        parentTaskId: main.id,
        sourceTaskId: main.id,
      });

      assert.equal(inherited.workspacePath, prepared.workspacePath);
      assert.equal(inherited.workspacePath, h.paths.workspace(main.id));
      assert.equal(inherited.branch, null);
      const meta = h.service.readMeta(child.id)!;
      assert.equal(meta.mode, "default");
      assert.equal(meta.rootTaskId, main.id);
      assert.equal(meta.worktreePath, h.paths.workspace(main.id));
    } finally {
      await h.close();
    }
  });

  it("multi-level handoff chains share the root workspace", async () => {
    const h = await setup();
    try {
      const root = await h.makeTask();
      const rootPrepared = await h.service.prepare({
        taskId: root.id,
        traceId: root.traceId,
        workspacePath: h.paths.workspace(root.id),
      });

      const middle = await h.makeTask({
        parentTaskId: root.id,
        sourceTaskId: root.id,
        traceId: root.traceId,
      });
      const middlePrepared = await h.service.prepare({
        taskId: middle.id,
        traceId: middle.traceId,
        workspacePath: h.paths.workspace(middle.id),
        parentTaskId: root.id,
        sourceTaskId: root.id,
      });

      // Legacy lineage without sourceTaskId must fall back to the direct parent.
      const leaf = await h.makeTask({
        parentTaskId: middle.id,
        traceId: root.traceId,
      });
      const leafPrepared = await h.service.prepare({
        taskId: leaf.id,
        traceId: leaf.traceId,
        workspacePath: h.paths.workspace(leaf.id),
        parentTaskId: middle.id,
      });

      assert.equal(middlePrepared.workspacePath, rootPrepared.workspacePath);
      assert.equal(leafPrepared.workspacePath, rootPrepared.workspacePath);
      assert.equal(h.service.readMeta(middle.id)?.rootTaskId, root.id);
      assert.equal(h.service.readMeta(leaf.id)?.rootTaskId, root.id);
    } finally {
      await h.close();
    }
  });

  it("settles a shared default workspace once for the whole chain", async () => {
    const h = await setup();
    try {
      const main = await h.makeTask();
      const prepared = await h.service.prepare({
        taskId: main.id,
        traceId: main.traceId,
        workspacePath: h.paths.workspace(main.id),
      });
      const child = await h.makeTask({
        parentTaskId: main.id,
        sourceTaskId: main.id,
        traceId: main.traceId,
      });
      await h.service.prepare({
        taskId: child.id,
        traceId: child.traceId,
        workspacePath: h.paths.workspace(child.id),
        parentTaskId: main.id,
        sourceTaskId: main.id,
      });

      writeFileSync(join(prepared.workspacePath, "shared.txt"), "done");
      await h.complete(main.id, "completed");
      await h.complete(child.id, "completed");
      await h.service.finalize(child.id, "completed");
      await h.service.finalize(main.id, "completed");

      assert.equal(h.service.readMeta(main.id)?.state, "committed");
      assert.equal(h.service.readMeta(child.id)?.state, "committed");
      assert.equal(git(prepared.workspacePath, "status", "--porcelain").trim(), "");
      assert.equal(
        git(prepared.workspacePath, "log", "--oneline").trim().split("\n").length,
        1,
      );
    } finally {
      await h.close();
    }
  });

  it("rejects working directories with control characters", async () => {
    const h = await setup();
    try {
      await assert.rejects(
        () => h.service.validateWorkingDir("bad\u0000dir"),
        GoalWorkspaceError,
      );
    } finally {
      await h.close();
    }
  });
});
