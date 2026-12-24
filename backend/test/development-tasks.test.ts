import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  idMatchesText,
  parseDevelopmentTasks,
  stripHandoffPayload,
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

  it("merges a checked checkbox into the heading item with the same id", () => {
    const items = parseDevelopmentTasks(
      ["### T-01 backend scaffold", "- [x] T-01", "### T-02 frontend", "- [ ] T-02"].join(
        "\n",
      ),
    );
    assert.deepEqual(items, [
      { id: "T-01", title: "backend scaffold", done: true },
      { id: "T-02", title: "frontend", done: false },
    ]);
  });

  it("matches task ids in worker objectives", () => {
    assert.equal(idMatchesText("T-01", "Implement T-01 scaffold"), true);
    assert.equal(idMatchesText("T-01", "Implement T-010 scaffold"), false);
    assert.equal(idMatchesText("item 1", "Handle item 1 first"), true);
    assert.equal(idMatchesText("item 1", "Handle item 10 first"), false);
  });

  it("strips the inlined handoff payload from an objective", () => {
    const objective = [
      "Implement T-01 scaffold",
      "Source task: task_abc; trace: task_abc; target worker: frontend.",
      "",
      "# Handoff payload (source task: task_abc)",
      "",
      "### T-01 scaffold",
      "- [ ] T-01",
      "### T-02 generator",
      "- [ ] T-02",
      "",
      "# 用户确认的答案",
      "- Q1：答案",
    ].join("\n");
    assert.equal(
      stripHandoffPayload(objective),
      "Implement T-01 scaffold\nSource task: task_abc; trace: task_abc; target worker: frontend.",
    );
    assert.equal(stripHandoffPayload("Implement T-01"), "Implement T-01");
    assert.equal(
      stripHandoffPayload("Implement T-01\n# handoff payload (source task: x)\nT-02"),
      "Implement T-01",
    );
  });

  it("parses the two-phase skeleton document after placeholders are filled in blocks", () => {
    const skeleton = [
      "# 开发任务清单",
      "",
      "已确认范围：仅做示例范围复述。",
      "",
      "### T-01 后端接口",
      "- [ ] T-01",
      "- 依赖：无",
      "<!-- DETAIL:T-01 -->",
      "",
      "### T-02 前端页面",
      "- [ ] T-02",
      "- 依赖：T-01",
      "<!-- DETAIL:T-02 -->",
    ].join("\n");
    const filled = skeleton
      .replace(
        "<!-- DETAIL:T-01 -->",
        ["- 目标：实现接口", "- 依赖：无", "- 验收标准：接口通过", ""].join("\n"),
      )
      .replace(
        "<!-- DETAIL:T-02 -->",
        ["- 目标：实现页面", "- 依赖：T-01", "- 验收标准：页面展示数据", ""].join("\n"),
      );
    assert.doesNotMatch(filled, /DETAIL:/);
    assert.deepEqual(parseDevelopmentTasks(filled), [
      { id: "T-01", title: "后端接口", done: false },
      { id: "T-02", title: "前端页面", done: false },
    ]);
    assert.match(filled, /- \[ \] T-01/);
    assert.match(filled, /- 依赖：T-01/);
  });
});
