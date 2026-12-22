import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createAgentOsPiTools } from "../src/execution/agentos/pi-tools.js";
import type { AgentOsOperations } from "../src/execution/agentos/operations.js";

function fakeOperations(calls: { cwd: string }[]): AgentOsOperations {
  const unexpected = async () => {
    throw new Error("unexpected filesystem call");
  };
  return {
    bash: {
      async exec(_command, cwd, options) {
        calls.push({ cwd });
        options.onData(Buffer.from("/workspace\n"));
        return { exitCode: 0 };
      },
    },
    read: { readFile: unexpected, access: unexpected },
    write: { writeFile: unexpected, mkdir: unexpected },
    edit: { readFile: unexpected, writeFile: unexpected, access: unexpected },
  };
}

describe("AgentOS Pi shell tools", () => {
  it("always exposes bash with the VM workspace cwd, even on win32 hosts", async () => {
    const calls: { cwd: string }[] = [];
    const tools = createAgentOsPiTools({
      cwd: "/workspace",
      operations: fakeOperations(calls),
      allowShell: true,
    });
    const names = tools.map((tool) => tool.name);
    assert.ok(names.includes("bash"), `expected bash tool, got ${names.join(", ")}`);
    assert.equal(names.includes("powershell"), false);

    const bash = tools.find((tool) => tool.name === "bash")!;
    await bash.execute(
      "call_1",
      { command: "pwd" },
      undefined,
      undefined,
      undefined as never,
    );
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.cwd, "/workspace");
  });

  it("omits the shell tool when allowShell is false", () => {
    const tools = createAgentOsPiTools({
      cwd: "/workspace",
      operations: fakeOperations([]),
      allowShell: false,
    });
    assert.equal(tools.some((tool) => tool.name === "bash"), false);
  });
});
