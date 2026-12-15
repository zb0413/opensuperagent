import { mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { App } from "../../src/app.js";
import { ApiServer } from "../../src/api/server.js";
import { Store } from "../../src/storage/index.js";
import { loadConfig, type AppConfig } from "../../src/config.js";
import { importSeed } from "../../src/catalog/index.js";
import type { TeamSpec } from "../../src/types.js";
import { createFixtureFacadeFactory } from "./fixture-session.js";
import type { FacadeFactory } from "../../src/session/manager.js";
import type { FeishuSetupOverrides } from "../../src/channels/feishu-setup.js";
export async function removeTempDir(path: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      rmSync(path, { recursive: true, force: true });
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (!["EPERM", "EBUSY"].includes(code ?? "")) throw error;
      if (attempt >= 100) return;
      await delay(50);
    }
  }
}

export function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

// Fixtures import the legacy `teams/seed` pack, so their team must list the
// worker ids from that pack rather than the default seed_ssf team.
export const FIXTURE_WORKS = [
  "backend",
  "coding",
  "data",
  "docs",
  "frontend",
  "ops",
  "qa",
  "requirements-analysis",
  "research",
  "review",
  "triage",
];

export function fixtureTeam(workers: readonly string[], triage = ""): TeamSpec {
  return {
    id: "fixture",
    description: "Test fixture team",
    triage,
    workers: [...workers],
  };
}

/** Override the config's teams with a fixture team over the given workers. */
export function setFixtureTeams(
  config: AppConfig,
  workers: readonly string[],
  triage = "",
): void {
  config.teams = [fixtureTeam(workers, triage)];
}

const defaultFixtureTeams = () => [
  fixtureTeam(FIXTURE_WORKS.filter((id) => id !== "triage")),
];

export async function temporaryApp(
  wrap?: (factory: FacadeFactory) => FacadeFactory,
  configure?: (config: AppConfig) => void,
  feishuSetup?: FeishuSetupOverrides,
) {
  const dir = mkdtempSync(join(tmpdir(), "osa-integration-"));
  const config = loadConfig(resolve("config.example.yaml"));
  config.instance.data_root = dir;
  config.console.listen = "127.0.0.1:0";
  config.supervisor.interval_sec = 100;
  config.teams = defaultFixtureTeams();
  configure?.(config);
  let fixture: FacadeFactory;
  const app = await App.create(config, {
    legacyLlm: null,
    testFacadeFactory: (opts) => fixture(opts),
    feishuSetup,
  });
  const factory = createFixtureFacadeFactory({
    store: app.store,
    routerTools: app.routerTools,
    workerControls: app.workerControls,
    events: app.events,
  });
  fixture = wrap ? wrap(factory) : factory;
  await importSeed(app.store, resolve("teams/seed"));
  const api = new ApiServer(app);
  return {
    app,
    api,
    dir,
    async close() {
      await api.stop();
      await app.stop();
      await removeTempDir(dir);
    },
  };
}
export async function temporaryStore(
  configure?: (config: AppConfig) => void,
  keepDir = false,
) {
  const dir = mkdtempSync(join(tmpdir(), "osa-store-"));
  const config = loadConfig(resolve("config.example.yaml"));
  config.instance.data_root = dir;
  config.teams = defaultFixtureTeams();
  configure?.(config);
  const store = await Store.open(config);
  return {
    store,
    dir,
    config,
    async close() {
      await store.close();
      if (!keepDir) await removeTempDir(dir);
    },
  };
}
export async function httpServer(
  handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>,
) {
  const server = createServer((req, res) => {
    void Promise.resolve(handler(req, res)).catch((e) => {
      res.writeHead(500);
      res.end(String(e));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("No address");
  return {
    url: `http://127.0.0.1:${addr.port}`,
    async close() {
      await new Promise<void>((r) => {
        server.close(() => r());
        server.closeAllConnections();
      });
    },
  };
}
export const delay = (ms: number) =>
  new Promise<void>((r) => setTimeout(r, ms));
export async function eventually(
  predicate: () => boolean | Promise<boolean>,
  timeout = 10000,
) {
  const until = Date.now() + timeout;
  while (!(await predicate())) {
    if (Date.now() > until) throw new Error("Timed out waiting for condition");
    await delay(10);
  }
}
export async function jsonBody(req: IncomingMessage) {
  let text = "";
  for await (const chunk of req) text += String(chunk);
  return JSON.parse(text || "{}");
}
