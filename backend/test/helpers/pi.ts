import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { App } from "../../src/app.js";
import { loadConfig } from "../../src/config.js";
import { importSeed } from "../../src/catalog/index.js";
import { FIXTURE_WORKS, httpServer, setFixtureTeams } from "./harness.js";
import { streamReply, type Reply } from "./pizza.js";

process.env.OPENSUPERAGENT_AGENTOS_TEST_MODE = "1";

const TOOL_RESULT = "_submit_result";

function defaultPiReply(body: any): Reply {
  const wantTool = !body.messages?.some(
    (m: any) =>
      Array.isArray(m.tool_calls) &&
      m.tool_calls.some((call: any) => call.function?.name === TOOL_RESULT),
  );
  return wantTool
    ? {
        calls: [
          {
            name: TOOL_RESULT,
            args: {
              outcome: "completed",
              notice: "Pi done",
              summary: "Pi verification",
            },
            id: "call-pi-1",
          },
        ],
      }
    : { text: "Done" };
}

/** Minimal OpenAI-compatible mock for Pi SDK tool calls. */
export async function piHarness(
  configure?: (config: import("../../src/config.js").AppConfig) => void,
  respond?: (body: any, requestIndex: number) => Reply | Promise<Reply>,
) {
  const requests: any[] = [];
  const remote = await httpServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    requests.push(body);
    const reply = respond
      ? await respond(body, requests.length - 1)
      : defaultPiReply(body);
    streamReply(res, reply);
  });

  const dir = mkdtempSync(join(tmpdir(), "osa-pi-test-"));
  const config = loadConfig(resolve("config.example.yaml"));
  config.instance.data_root = dir;
  config.supervisor.agent_type = "pi";
  setFixtureTeams(config, FIXTURE_WORKS);
  configure?.(config);
  const app = await App.create(config, { legacyLlm: null });
  await importSeed(app.store, resolve("teams/developer"));
  const plan = (await app.store.catalog.getDefinition("plan"))!;
  await app.store.catalog.upsertDefinition({ ...plan, agent_type: "pi" });
  await app.settings.saveProvider({
    id: "probe",
    name: "Probe",
    baseUrl: remote.url,
    apiKey: "probe-secret",
    models: ["router", "worker-a"],
    maxTokens: 1024,
  });
  await app.settings.saveRouting({
    router: { providerId: "probe", model: "router" },
    worker: { providerId: "probe", model: "worker-a" },
    profiles: {},
  });
  const task = async () => {
    const trigger = (await app.submitConsole({ text: "Pi verification" })).trigger;
    return (await app.routerTools.startTask({
      sessionId: "router",
      runId: "fixture",
      toolCallId: `start-${trigger.id}`,
      triggerIds: [trigger.id],
      definition: "plan",
      objective: "Pi verification",
    })).taskId;
  };
  return {
    app,
    config,
    requests,
    task,
    async close() {
      await app.stop();
      await remote.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
