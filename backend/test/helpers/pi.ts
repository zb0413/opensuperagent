import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { App } from "../../src/app.js";
import { loadConfig } from "../../src/config.js";
import { importSeed } from "../../src/catalog/index.js";
import { FIXTURE_WORKS, httpServer, setFixtureTeams } from "./harness.js";

process.env.OPENSUPERAGENT_AGENTOS_TEST_MODE = "1";

const TOOL_RESULT = "_submit_result";

/** Minimal OpenAI-compatible mock for Pi SDK tool calls. */
export async function piHarness(
  configure?: (config: import("../../src/config.js").AppConfig) => void,
) {
  const requests: any[] = [];
  const remote = await httpServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    requests.push(body);
    const wantTool = !body.messages?.some(
      (m: any) =>
        Array.isArray(m.tool_calls) &&
        m.tool_calls.some((call: any) => call.function?.name === TOOL_RESULT),
    );
    const toolCall = {
      index: 0,
      id: "call-pi-1",
      type: "function",
      function: {
        name: TOOL_RESULT,
        arguments: JSON.stringify({
          outcome: "completed",
          notice: "Pi done",
          summary: "Pi verification",
        }),
      },
    };
    const chunksOut = [
      {
        id: "pi",
        object: "chat.completion.chunk",
        created: 1,
        model: "fixture",
        choices: [
          {
            index: 0,
            delta: wantTool
              ? { role: "assistant", tool_calls: [toolCall] }
              : { role: "assistant", content: "Done" },
            finish_reason: null,
          },
        ],
      },
      {
        id: "pi",
        object: "chat.completion.chunk",
        created: 1,
        model: "fixture",
        choices: [
          {
            index: 0,
            delta: {},
            finish_reason: wantTool ? "tool_calls" : "stop",
          },
        ],
      },
    ];
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
    });
    for (const chunk of chunksOut)
      res.write(`data: ${JSON.stringify(chunk)}\n\n`);
    res.end("data: [DONE]\n\n");
  });

  const dir = mkdtempSync(join(tmpdir(), "osa-pi-test-"));
  const config = loadConfig(resolve("config.example.yaml"));
  config.instance.data_root = dir;
  config.supervisor.agent_type = "pi";
  setFixtureTeams(config, FIXTURE_WORKS);
  configure?.(config);
  const app = await App.create(config, { legacyLlm: null });
  await importSeed(app.store, resolve("teams/developer"));
  const coding = (await app.store.catalog.getDefinition("coding"))!;
  await app.store.catalog.upsertDefinition({ ...coding, agent_type: "pi" });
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
      definition: "coding",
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
