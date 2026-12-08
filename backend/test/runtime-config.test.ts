import { it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config.js";
import { resolveRoleAgentType } from "../src/agent-type.js";

it("resolves the default agent type and migrates the former auto selector", () => {
  const dir = mkdtempSync(join(tmpdir(), "osa-runtime-config-"));
  const file = join(dir, "config.json");
  try {
    for (const config of [
      {},
      { agent: {} },
      { agent: { engine: "pizza" } },
      { agent: { engine: "auto" } },
    ]) {
      writeFileSync(file, JSON.stringify(config));
      const loaded = loadConfig(file);
      assert.equal(loaded.agent.engine, "pizza");
      assert.equal(loaded.supervisor.agent_type, "pizza");
    }
    writeFileSync(file, JSON.stringify({ supervisor: { agent_type: "pi" } }));
    assert.equal(loadConfig(file).supervisor.agent_type, "pi");
    writeFileSync(
      file,
      JSON.stringify({
        supervisor: { agent_type: "pi" },
        agent: { engine: "pizza" },
      }),
    );
    assert.equal(loadConfig(file).supervisor.agent_type, "pi");
    writeFileSync(file, JSON.stringify({ agent: { engine: "pi" } }));
    assert.equal(loadConfig(file).supervisor.agent_type, "pi");
    for (const engine of ["builtin", "mvp", "unknown"]) {
      writeFileSync(file, JSON.stringify({ agent: { engine } }));
      assert.throws(() => loadConfig(file), /pizza/);
    }
    writeFileSync(file, JSON.stringify({ supervisor: { agent_type: "other" } }));
    assert.throws(() => loadConfig(file), /pizza|pi/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("defaults teams_dir to teams and validates configured paths", () => {
  const dir = mkdtempSync(join(tmpdir(), "osa-runtime-teams-"));
  const file = join(dir, "config.json");
  try {
    writeFileSync(file, JSON.stringify({}));
    assert.equal(loadConfig(file).teams_dir, "teams");
    writeFileSync(file, JSON.stringify({ teams_dir: "custom-teams" }));
    assert.equal(loadConfig(file).teams_dir, "custom-teams");
    writeFileSync(file, JSON.stringify({ teams_dir: 123 }));
    assert.throws(() => loadConfig(file), /teams_dir/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("resolves router and watchdog agent types with role overrides", () => {
  const dir = mkdtempSync(join(tmpdir(), "osa-runtime-role-agent-"));
  const file = join(dir, "config.json");
  try {
    writeFileSync(file, JSON.stringify({ supervisor: { agent_type: "pi" } }));
    const inherited = loadConfig(file);
    assert.equal(inherited.router.agent_type, undefined);
    assert.equal(inherited.watchdog.agent_type, undefined);

    writeFileSync(
      file,
      JSON.stringify({
        supervisor: { agent_type: "pi" },
        router: { agent_type: "pizza" },
        watchdog: { agent_type: "pi" },
      }),
    );
    const overridden = loadConfig(file);
    assert.equal(
      resolveRoleAgentType(overridden.router.agent_type, overridden.supervisor.agent_type),
      "pizza",
    );
    assert.equal(
      resolveRoleAgentType(overridden.watchdog.agent_type, overridden.supervisor.agent_type),
      "pi",
    );
    assert.equal(
      resolveRoleAgentType(inherited.router.agent_type, inherited.supervisor.agent_type),
      "pi",
    );
    writeFileSync(file, JSON.stringify({ router: { agent_type: "unknown" } }));
    assert.throws(() => loadConfig(file), /pizza|pi/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
