import { it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Task } from "../src/types.js";
import {
  MAX_FILE_BYTES,
  WorkspacePathError,
  workspaceFile,
  workspaceSnapshot,
  workspaceTree,
} from "../src/api/workspace-view.js";

function taskAt(workspacePath: string, artifacts: string[] = []): Task {
  return {
    id: "task_test",
    ownerId: "router",
    objective: "Inspect workspace",
    definition: {} as Task["definition"],
    originTriggerId: "trigger_test",
    workspacePath,
    branch: null,
    status: "completed",
    result: { outcome: "completed", notice: "", summary: "", artifacts },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

function git(cwd: string, args: string[]): void {
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function withTempDir(run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "osa-workspace-"));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

it("reports plain workspaces and artifact metadata", () => {
  withTempDir((dir) => {
    writeFileSync(join(dir, "report.md"), "hello report");
    mkdirSync(join(dir, "notes"));
    const snapshot = workspaceSnapshot(
      taskAt(dir, ["report.md", join(dir, "notes", "notes.md"), "missing.md"]),
    );
    assert.equal(snapshot.mode, "plain");
    assert.equal(snapshot.message, "not-git");
    assert.equal(snapshot.changes.length, 0);
    assert.deepEqual(
      snapshot.artifacts.map((a) => [a.exists, a.size]),
      [
        [true, 12],
        [false, null],
        [false, null],
      ],
    );
  });
});

it("lists git changes and reads diffs or untracked content", () => {
  withTempDir((dir) => {
    git(dir, ["init", "-q"]);
    git(dir, ["config", "user.email", "test@example.com"]);
    git(dir, ["config", "user.name", "Test"]);
    writeFileSync(join(dir, "tracked.txt"), "before\n");
    git(dir, ["add", "tracked.txt"]);
    git(dir, ["commit", "-qm", "initial"]);
    writeFileSync(join(dir, "tracked.txt"), "after\n");
    writeFileSync(join(dir, "new.txt"), "new content\n");

    const task = taskAt(dir, ["new.txt"]);
    const snapshot = workspaceSnapshot(task);
    assert.equal(snapshot.mode, "git");
    assert.equal(snapshot.message, null);
    assert.ok(snapshot.changes.some((c) => c.path === "tracked.txt" && c.status.includes("M")));
    assert.ok(snapshot.changes.some((c) => c.path === "new.txt" && c.isUntracked));
    assert.equal(snapshot.artifacts[0]?.exists, true);

    const diff = workspaceFile(task, "tracked.txt", "change", "M");
    assert.ok(diff.content.includes("+after"));
    assert.equal(diff.truncated, false);

    const untracked = workspaceFile(task, "new.txt", "change", "??");
    assert.equal(untracked.content, "new content\n");
  });
});

it("expands untracked directories into individual files", () => {
  withTempDir((dir) => {
    git(dir, ["init", "-q"]);
    git(dir, ["config", "user.email", "test@example.com"]);
    git(dir, ["config", "user.name", "Test"]);
    writeFileSync(join(dir, "tracked.txt"), "before\n");
    git(dir, ["add", "tracked.txt"]);
    git(dir, ["commit", "-qm", "initial"]);

    mkdirSync(join(dir, "doc"));
    writeFileSync(join(dir, "doc", "requirements.md"), "# requirements\n");

    const task = taskAt(dir);
    const snapshot = workspaceSnapshot(task);
    assert.equal(snapshot.mode, "git");
    assert.ok(
      snapshot.changes.some(
        (c) => c.path === "doc/requirements.md" && c.isUntracked,
      ),
    );
    assert.ok(!snapshot.changes.some((c) => c.path === "doc"));

    const file = workspaceFile(task, "doc/requirements.md", "change", "??");
    assert.equal(file.message, null);
    assert.equal(file.content, "# requirements\n");
  });
});

it("returns a diff for deleted tracked files", () => {
  withTempDir((dir) => {
    git(dir, ["init", "-q"]);
    git(dir, ["config", "user.email", "test@example.com"]);
    git(dir, ["config", "user.name", "Test"]);
    writeFileSync(join(dir, "deleted.txt"), "remove me\n");
    git(dir, ["add", "deleted.txt"]);
    git(dir, ["commit", "-qm", "initial"]);
    unlinkSync(join(dir, "deleted.txt"));

    const task = taskAt(dir);
    const snapshot = workspaceSnapshot(task);
    assert.ok(snapshot.changes.some((change) => change.path === "deleted.txt"));

    const diff = workspaceFile(task, "deleted.txt", "change", "D");
    assert.equal(diff.message, null);
    assert.ok(diff.content.includes("--- a/deleted.txt"));
    assert.ok(diff.content.includes("-remove me"));
  });
});

it("rejects paths outside the task workspace", () => {
  withTempDir((dir) => {
    const task = taskAt(dir, ["../outside.txt"]);
    assert.throws(
      () => workspaceFile(task, "../outside.txt", "artifact"),
      WorkspacePathError,
    );
    assert.equal(workspaceSnapshot(task).artifacts[0]?.exists, false);
  });
});

it("truncates large file contents", () => {
  withTempDir((dir) => {
    writeFileSync(join(dir, "large.txt"), "x".repeat(MAX_FILE_BYTES + 100));
    const file = workspaceFile(taskAt(dir), "large.txt", "artifact");
    assert.equal(file.truncated, true);
    assert.equal(file.content.length, MAX_FILE_BYTES);
    assert.equal(file.message, null);
  });
});

it("builds a workspace file tree with nested directories", () => {
  withTempDir((dir) => {
    mkdirSync(join(dir, "doc"));
    writeFileSync(join(dir, "doc", "requirements.md"), "# requirements\n");
    mkdirSync(join(dir, "src", "nested"), { recursive: true });
    writeFileSync(join(dir, "src", "nested", "code.ts"), "export {};\n");
    writeFileSync(join(dir, "README.md"), "# readme\n");
    mkdirSync(join(dir, "node_modules", "pkg"), { recursive: true });
    writeFileSync(join(dir, "node_modules", "pkg", "index.js"), "module.exports = {};\n");
    mkdirSync(join(dir, ".git"));
    writeFileSync(join(dir, ".git", "config"), "[core]\n");
    mkdirSync(join(dir, "empty"));
    mkdirSync(join(dir, ".hidden"));
    writeFileSync(join(dir, ".hidden", "secret.txt"), "secret\n");

    const tree = workspaceTree(taskAt(dir));
    assert.equal(tree.message, null);
    assert.equal(tree.taskId, "task_test");
    assert.deepEqual(
      tree.roots.map((node) => node.path),
      ["doc", "src", "README.md"],
    );
    const doc = tree.roots.find((node) => node.path === "doc");
    assert.deepEqual(doc?.children.map((node) => node.path), [
      "doc/requirements.md",
    ]);
    const src = tree.roots.find((node) => node.path === "src");
    assert.deepEqual(src?.children.map((node) => node.path), ["src/nested"]);
    assert.deepEqual(src?.children[0]?.children.map((node) => node.path), [
      "src/nested/code.ts",
    ]);
    assert.ok(!tree.roots.some((node) => node.path === "node_modules"));
    assert.ok(!tree.roots.some((node) => node.path === ".git"));
    assert.ok(!tree.roots.some((node) => node.path === ".hidden"));
    assert.ok(!tree.roots.some((node) => node.path === "empty"));
  });
});

it("reports a missing workspace for the file tree", () => {
  withTempDir((dir) => {
    const tree = workspaceTree(taskAt(join(dir, "not-there")));
    assert.equal(tree.message, "missing");
    assert.deepEqual(tree.roots, []);
  });
});
