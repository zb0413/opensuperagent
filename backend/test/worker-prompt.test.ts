import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildResultFollowupPrompt,
  buildWorkerPrompt,
} from "../src/worker/loop.js";

describe("worker prompt shell and workspace guidance", () => {
  it("requires environment probing and explicit working paths before shell commands", () => {
    for (const agent of ["pi", "pizza"] as const) {
      const prompt = buildWorkerPrompt(
        "Do the task.",
        [],
        agent,
        [],
        "C:/data/workspaces/task_1",
        "/workspace",
      );
      assert.match(prompt, /Shell execution protocol/);
      assert.match(prompt, /Linux bash inside the AgentOS VM/);
      assert.match(prompt, /never use PowerShell cmdlets/);
      assert.match(prompt, /environment probe/);
      assert.match(prompt, /explicit working path \/workspace/);
      assert.match(prompt, /host workspace is C:\/data\/workspaces\/task_1/);
    }
  });

  it("mentions bash (not powershell) in the Pi tool interface", () => {
    const prompt = buildWorkerPrompt("System.", [], "pi", [], "/host/ws", "/workspace");
    assert.match(prompt, /read\/write\/edit and, when authorized, bash/);
    assert.doesNotMatch(prompt, /bash\/powershell/);
  });

  it("includes truncated output continuation and shell probing in follow-up prompts", () => {
    const prompt = buildResultFollowupPrompt("pi", 1, 2, "PARTIAL OUTPUT");
    assert.match(prompt, /PARTIAL OUTPUT/);
    assert.match(prompt, /probe the environment and confirm the working path/);
  });
});
