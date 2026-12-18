import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  idMatchesText,
  parseDevelopmentTasks,
} from "../src/triage/development-tasks.js";

describe("development task checklist parsing", () => {
  it("parses real plan-worker headings into task ids", () => {
    const items = parseDevelopmentTasks(
      [
        "# K8s 管理控制台 — 开发任务清单",
        "## 2. 任务明细",
        "### T-01 后端工程脚手架与全局约定",
        "- 阶段/依赖：后端｜无",
        "- 验收标准：构建通过",
        "### T-02 前端工程脚手架",
      ].join("\n"),
    );
    assert.deepEqual(items, [
      { id: "T-01", title: "后端工程脚手架与全局约定", done: false },
      { id: "T-02", title: "前端工程脚手架", done: false },
    ]);
  });

  it("parses checkbox items and their done state", () => {
    const items = parseDevelopmentTasks(
      ["# Development tasks", "- [ ] item 1", "- [x] T-07 audit log", "- [ ] item 1"].join(
        "\n",
      ),
    );
    assert.deepEqual(items, [
      { id: "item 1", title: "item 1", done: false },
      { id: "T-07", title: "audit log", done: true },
    ]);
  });

  it("deduplicates mixed heading and checkbox ids", () => {
    const items = parseDevelopmentTasks(
      ["### T-01 backend", "- [ ] T-01 backend"].join("\n"),
    );
    assert.deepEqual(items, [
      { id: "T-01", title: "backend", done: false },
    ]);
  });

  it("matches task ids in worker objectives", () => {
    assert.equal(idMatchesText("T-01", "Implement T-01 scaffold"), true);
    assert.equal(idMatchesText("T-01", "Implement T-010 scaffold"), false);
    assert.equal(idMatchesText("item 1", "Handle item 1 first"), true);
    assert.equal(idMatchesText("item 1", "Handle item 10 first"), false);
  });
});
