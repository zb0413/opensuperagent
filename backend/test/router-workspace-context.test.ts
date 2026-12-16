import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";
import { loadConfig } from "../src/config.js";
import { DataPaths } from "../src/paths.js";
import {
  buildRouterSystemPrompt,
  formatRouterBatch,
} from "../src/router/prompts.js";
import {
  buildWorkspaceEvidence,
  formatWorkspaceEvidence,
} from "../src/router/workspace-context.js";
import {
  removeTempDir,
  setFixtureTeams,
  temporaryApp,
} from "./helpers/harness.js";

describe("router workspace evidence", () => {
  it("prefers the user working directory and includes key documents", async () => {
    const userDir = mkdtempSync(join(tmpdir(), "osa-router-user-"));
    const dataRoot = mkdtempSync(join(tmpdir(), "osa-router-data-"));
    try {
      mkdirSync(join(userDir, "docs"), { recursive: true });
      mkdirSync(join(dataRoot, "workspaces"), { recursive: true });
      writeFileSync(
        join(userDir, "docs", "requirements.md"),
        "可观察验收标准：能够上传图片并输出分类结果",
        "utf8",
      );
      writeFileSync(join(userDir, "notes.txt"), "extra note", "utf8");
      writeFileSync(join(dataRoot, "workspaces", "default.txt"), "ignored", "utf8");

      const evidence = buildWorkspaceEvidence(new DataPaths(dataRoot), userDir);
      assert.equal(evidence.source, "user");
      assert.equal(evidence.root, userDir);
      assert.ok(evidence.files.includes("docs/requirements.md"));
      assert.ok(!evidence.files.includes("default.txt"));
      const rendered = formatWorkspaceEvidence(evidence);
      assert.match(rendered, /Workspace evidence \(source=user/);
      assert.match(rendered, /docs\/requirements\.md/);
      assert.match(rendered, /可观察验收标准/);
    } finally {
      await removeTempDir(userDir);
      await removeTempDir(dataRoot);
    }
  });

  it("scopes the default root to the task workspace and bounds the file list", async () => {
    const dataRoot = mkdtempSync(join(tmpdir(), "osa-router-default-"));
    const paths = new DataPaths(dataRoot);
    const taskId = "task_default";
    try {
      mkdirSync(paths.workspace(taskId), { recursive: true });
      writeFileSync(join(paths.workspace(taskId), "default.txt"), "task file", "utf8");
      writeFileSync(join(paths.workspaces, "sibling.txt"), "must not leak", "utf8");
      for (let i = 0; i < 205; i += 1) {
        writeFileSync(join(paths.workspace(taskId), `f${i}.txt`), "x", "utf8");
      }
      const evidence = buildWorkspaceEvidence(paths, null, taskId);
      assert.equal(evidence.source, "default");
      assert.equal(evidence.root, resolve(paths.workspace(taskId)));
      assert.equal(evidence.truncated, true);
      assert.equal(evidence.files.length, 200);
      assert.ok(evidence.files.includes("default.txt"));
      assert.ok(!evidence.files.includes("sibling.txt"));
    } finally {
      await removeTempDir(dataRoot);
    }
  });

  it("finds nested requirements documents under the task workspace root", async () => {
    const dataRoot = mkdtempSync(join(tmpdir(), "osa-router-nested-"));
    const paths = new DataPaths(dataRoot);
    try {
      const nested = join(paths.workspace("task_1"), "repo", "docs");
      mkdirSync(nested, { recursive: true });
      writeFileSync(
        join(nested, "requirements.md"),
        "nested confirmed requirements",
        "utf8",
      );
      const evidence = buildWorkspaceEvidence(paths, null, "task_1");
      assert.equal(evidence.source, "default");
      assert.equal(evidence.root, resolve(paths.workspace("task_1")));
      assert.ok(
        evidence.keyDocuments.some(
          (doc) =>
            doc.path.endsWith("docs/requirements.md") &&
            doc.content.includes("nested confirmed requirements"),
        ),
      );
    } finally {
      await removeTempDir(dataRoot);
    }
  });

  it("isolates default evidence between sibling tasks", async () => {
    const dataRoot = mkdtempSync(join(tmpdir(), "osa-router-isolation-"));
    const paths = new DataPaths(dataRoot);
    try {
      mkdirSync(paths.workspace("task_a"), { recursive: true });
      mkdirSync(paths.workspace("task_b"), { recursive: true });
      writeFileSync(join(paths.workspace("task_a"), "a-only.txt"), "A", "utf8");
      writeFileSync(join(paths.workspace("task_b"), "b-only.txt"), "B", "utf8");

      const forA = buildWorkspaceEvidence(paths, null, "task_a");
      const forB = buildWorkspaceEvidence(paths, null, "task_b");
      assert.equal(forA.root, resolve(paths.workspace("task_a")));
      assert.equal(forB.root, resolve(paths.workspace("task_b")));
      assert.deepEqual(forA.files, ["a-only.txt"]);
      assert.deepEqual(forB.files, ["b-only.txt"]);
    } finally {
      await removeTempDir(dataRoot);
    }
  });

  it("renders routingPrompt and workspace evidence in the Router prompt", () => {
    const config = loadConfig(resolve("config.example.yaml"));
    config.teams = [
      {
        id: "example",
        description: "display only description",
        routingPrompt: "Only accept confirmed requirements",
        triage: "triage",
        workers: ["triage"],
      },
    ];
    const systemPrompt = buildRouterSystemPrompt(config, []);
    assert.match(systemPrompt, /Only accept confirmed requirements/);
    assert.doesNotMatch(systemPrompt, /display only description/);
    assert.match(systemPrompt, /Requirements-first gate/);

    const batch = formatRouterBatch({
      openTasks: [],
      items: [
        {
          triggerId: "trig_1",
          source: "console",
          actorId: "owner",
          preview: "paddlex 实现一个图片分类系统",
          workspace: {
            root: "/workspace",
            source: "default",
            files: ["docs/requirements.md"],
            keyDocuments: [
              { path: "docs/requirements.md", content: "confirmed acceptance criteria" },
            ],
            truncated: false,
          },
        },
      ],
    });
    assert.match(batch, /Workspace evidence \(source=default/);
    assert.match(batch, /docs\/requirements\.md/);
    assert.match(batch, /confirmed acceptance criteria/);
  });

  it("renders continuation lineage without re-classifying the goal", () => {
    const config = loadConfig(resolve("config.example.yaml"));
    config.teams = [
      {
        id: "developer",
        description: "display",
        routingPrompt: "confirmed requirements only",
        triage: "dev-triage",
        workers: ["dev-triage"],
      },
    ];
    assert.match(buildRouterSystemPrompt(config, []), /no-reclassification rule/);

    const batch = formatRouterBatch({
      openTasks: [],
      items: [
        {
          triggerId: "trig_2",
          source: "console",
          actorId: "owner",
          preview: "continue the previous task",
          continuation: {
            continueFromTaskId: "task_1",
            sourceTaskId: "task_1",
            parentTaskId: "task_1",
            traceId: "trace_1",
            targetDefinition: "dev-triage",
          },
        },
      ],
    });
    assert.match(batch, /continuation\(continueFromTaskId=task_1/);
    assert.match(batch, /targetDefinition=dev-triage/);
    assert.doesNotMatch(batch, /Workspace evidence/);
  });

  it("collects evidence for a submitted goal with a working directory", async () => {
    const userDir = mkdtempSync(join(tmpdir(), "osa-router-loop-"));
    const h = await temporaryApp();
    try {
      writeFileSync(join(userDir, "README.md"), "project notes", "utf8");
      await h.app.submitConsole({
        text: "paddlex 实现一个图片分类系统",
        workingDir: userDir,
      });
      assert.equal(await h.app.routerLoop.tick(), true);

      const evidenceEvent = (await h.app.events.list("router")).find(
        (event) => event.kind === "router.workspace_evidence",
      );
      assert.ok(evidenceEvent);
      const payload = evidenceEvent!.payload as Record<string, unknown>;
      assert.equal(payload.source, "user");
      assert.equal(payload.fileCount, 1);
      assert.equal(payload.truncated, false);
    } finally {
      await h.close();
      await removeTempDir(userDir);
    }
  });

  it("collects task-scoped evidence for a goal without a working directory", async () => {
    const h = await temporaryApp();
    try {
      assert.equal(h.app.agentMode, "llm");
      const result = await h.app.createGoal({
        text: "paddlex 实现一个图片分类系统",
      });
      assert.ok(result.taskId, "expected a reserved taskId");

      const taskWorkspace = join(h.dir, "workspaces", result.taskId!);
      mkdirSync(taskWorkspace, { recursive: true });
      writeFileSync(join(taskWorkspace, "goal-only.txt"), "task context", "utf8");
      writeFileSync(join(h.dir, "workspaces", "other-task-leak.txt"), "leak", "utf8");

      assert.equal(await h.app.routerLoop.tick(), true);

      const evidenceEvent = (await h.app.events.list("router")).find(
        (event) => event.kind === "router.workspace_evidence",
      );
      assert.ok(evidenceEvent);
      const payload = evidenceEvent!.payload as Record<string, unknown>;
      assert.equal(payload.source, "default");
      assert.equal(payload.fileCount, 1);
      assert.equal(payload.truncated, false);
    } finally {
      await h.close();
    }
  });

  it("starts the routed task in the submitted working directory", async () => {
    const userDir = mkdtempSync(join(tmpdir(), "osa-router-workdir-"));
    const h = await temporaryApp(undefined, (config) =>
      setFixtureTeams(config, ["dev-triage"], "dev-triage"),
    );
    try {
      await h.app.goalWorkspaces.validateWorkingDir(userDir);
      const trigger = (
        await h.app.submitConsole({ text: "paddlex 实现一个图片分类系统", workingDir: userDir })
      ).trigger;
      const started = await h.app.routerTools.startTask({
        sessionId: "router",
        toolCallId: "workdir-task",
        runId: "workdir-task",
        triggerIds: [trigger.id],
        definition: "dev-triage",
        objective: "paddlex 实现一个图片分类系统",
      });
      const task = (await h.app.store.tasks.get(started.taskId))!;
      assert.equal(task.branch, `goal/${started.taskId}`);
      assert.equal(h.app.goalWorkspaces.readMeta(started.taskId)?.mode, "worktree");
      assert.equal(
        h.app.goalWorkspaces.readMeta(started.taskId)?.sourceDir,
        userDir,
      );
    } finally {
      await h.close();
      await removeTempDir(userDir);
    }
  });
});
