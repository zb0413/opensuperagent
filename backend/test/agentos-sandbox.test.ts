import { it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SandboxConfig } from "../src/config.js";
import {
  VmPathResolver,
  createAgentOsOperations,
  createAgentOsVm,
} from "../src/execution/agentos/index.js";

const config: SandboxConfig = {
  provider: "agentos",
  failClosed: true,
  vmRoot: "/home/agentos",
  workspaceMount: "/workspace",
  skillsMount: "/skills",
  commandTimeoutMs: 5000,
  envAllowlist: ["PATH", "LANG", "TERM"],
  syncBackOnWrite: true,
};

it("defines fail-closed AgentOS sandbox settings", () => {
  assert.equal(config.provider, "agentos");
  assert.equal(config.failClosed, true);
  assert.equal(config.workspaceMount, "/workspace");
  assert.equal(config.skillsMount, "/skills");
});

it("keeps VM file paths inside the workspace and optional skill roots", () => {
  const root = mkdtempSync(join(tmpdir(), "osa-agentos-paths-"));
  try {
    const workspace = join(root, "workspace");
    const skills = join(root, "skills");
    mkdirSync(workspace);
    mkdirSync(skills);
    const resolver = new VmPathResolver({ config, hostWorkspace: workspace, hostSkills: skills });

    assert.equal(resolver.resolve("src/a.ts"), "/workspace/src/a.ts");
    assert.equal(resolver.resolve("/workspace/src/a.ts"), "/workspace/src/a.ts");
    assert.equal(
      resolver.resolve("/skills/SKILL.md", { allowSkills: true }),
      "/skills/SKILL.md",
    );
    assert.throws(() => resolver.resolve("../outside.txt"), /Path escapes workspace/);
    assert.throws(() => resolver.resolve("/etc/passwd"), /Path escapes workspace/);
    assert.equal(resolver.resolve("SKILL.md"), "/workspace/SKILL.md");
    assert.throws(
      () => resolver.resolve(join(root, "outside.txt")),
      /Path escapes workspace/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("maps drive-prefixed VM mount paths from Pi's Windows path.resolve back to VM paths", () => {
  const root = mkdtempSync(join(tmpdir(), "osa-agentos-drive-paths-"));
  try {
    const workspace = join(root, "workspace");
    const skills = join(root, "skills");
    mkdirSync(workspace);
    mkdirSync(skills);
    const resolver = new VmPathResolver({ config, hostWorkspace: workspace, hostSkills: skills });

    assert.equal(
      resolver.resolve("D:\\skills\\SKILL.md", { allowSkills: true }),
      "/skills/SKILL.md",
    );
    assert.equal(
      resolver.resolve("D:/skills/guide/intro.md", { allowSkills: true }),
      "/skills/guide/intro.md",
    );
    assert.equal(
      resolver.resolveHostPath(join(skills, "SKILL.md"), true),
      "/skills/SKILL.md",
    );
    assert.equal(
      resolver.resolve("D:\\workspace\\src\\a.ts"),
      "/workspace/src/a.ts",
    );

    assert.throws(
      () => resolver.resolve("D:\\outside.txt", { allowSkills: true }),
      /Path escapes workspace/,
    );
    assert.throws(
      () => resolver.resolve("D:\\Windows\\system.ini", { allowSkills: true }),
      /Path escapes workspace/,
    );
    assert.throws(
      () => resolver.resolve("\\\\server\\share\\SKILL.md", { allowSkills: true }),
      /Path escapes workspace/,
    );
    // Skills remain write-protected without explicit permission.
    assert.throws(
      () => resolver.resolve("D:\\skills\\SKILL.md"),
      /Path escapes workspace/,
    );

    if (process.platform === "win32") {
      assert.equal(
        resolver.resolve("D:\\SKILLS\\SKILL.md", { allowSkills: true }),
        "/skills/SKILL.md",
      );
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("runs shell and file operations in the AgentOS VM when the sidecar is available", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "osa-agentos-vm-"));
  try {
    const workspace = join(root, "workspace");
    mkdirSync(workspace);
    const vm = await createAgentOsVm({ config, hostWorkspace: workspace });
    try {
      const operations = createAgentOsOperations(vm, config);
      await operations.write.writeFile("vm.txt", "agentos-ok");
      const file = (await operations.read.readFile("vm.txt")).toString("utf8");
      assert.equal(file, "agentos-ok");

      const chunks: Buffer[] = [];
      const outcome = await operations.bash.exec("cat vm.txt", workspace, {
        onData: (chunk) => chunks.push(chunk),
      });
      assert.equal(outcome.exitCode, 0);
      assert.match(Buffer.concat(chunks).toString("utf8"), /agentos-ok/);
    } finally {
      await vm.dispose();
    }
  } catch (error) {
    const base = error instanceof Error ? error.message : String(error);
    const cause =
      error instanceof Error && error.cause
        ? error.cause instanceof Error
          ? error.cause.message
          : String(error.cause)
        : "";
    const message = `${base}\n${cause}`;
    if (/sidecar|platform package|AGENTOS_SIDECAR_BIN/i.test(message)) {
      t.skip(`AgentOS sidecar unavailable on this platform: ${message}`);
      return;
    }
    throw error;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
