import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { ServerResponse } from "node:http";
import { App } from "../../src/app.js";
import { loadConfig } from "../../src/config.js";
import { importSeed } from "../../src/catalog/index.js";
import {
  FIXTURE_WORKS,
  httpServer,
  jsonBody,
  removeTempDir,
  setFixtureTeams,
} from "./harness.js";

process.env.OPENSUPERAGENT_AGENTOS_TEST_MODE = "1";

export type Reply = {
  text?: string;
  finishReason?: string;
  calls?: { name: string; args: unknown; id?: string }[];
};
/** Keep arbitrary result text literal through Pizza's native CLI parser. */
export function resultCommand(value: unknown): string {
  return `_submit_result --json <<'TASK_RESULT'\n${JSON.stringify(value)}\nTASK_RESULT`;
}
export function submitResultCall(args: unknown, id?: string) {
  return { name: "cli", args: { command: resultCommand(args) }, ...(id ? { id } : {}) };
}
export function streamReply(res: ServerResponse, reply: Reply) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
  });
  const calls = reply.calls?.map((call, index) => ({
    index,
    id: call.id ?? `call-${index}-${Date.now()}`,
    type: "function",
    function: { name: call.name, arguments: JSON.stringify(call.args) },
  }));
  res.write(
    `data: ${JSON.stringify({ id: "completion", object: "chat.completion.chunk", created: 1, model: "fixture", choices: [{ index: 0, delta: { role: "assistant", ...(calls ? { tool_calls: calls } : { content: reply.text ?? "OK" }) }, finish_reason: null }] })}\n\n`,
  );
  res.write(
    `data: ${JSON.stringify({ id: "completion", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: reply.finishReason ?? (calls ? "tool_calls" : "stop") }], usage: { prompt_tokens: 30, completion_tokens: 10, total_tokens: 40 } })}\n\n`,
  );
  res.end("data: [DONE]\n\n");
}
export async function pizzaHarness(
  respond: (
    body: any,
    res: ServerResponse,
  ) => Reply | Promise<Reply | void> | void,
  configure?: (config: import("../../src/config.js").AppConfig) => void,
) {
  const requests: any[] = [];
  const headers: import("node:http").IncomingHttpHeaders[] = [];
  const remote = await httpServer(async (req, res) => {
    const body = await jsonBody(req);
    requests.push(body);
    headers.push(req.headers);
    const reply = await respond(body, res);
    if (reply) streamReply(res, reply);
  });
  const dir = mkdtempSync(join(tmpdir(), "osa-pizza-test-"));
  const config = loadConfig(resolve("config.example.yaml"));
  config.instance.data_root = dir;
  setFixtureTeams(config, FIXTURE_WORKS);
  configure?.(config);
  config.providers = [
    {
      name: "Probe",
      protocol: "openai-compatible",
      baseUrl: remote.url,
      apiKey: "probe-secret",
      models: ["router", "worker-a", "worker-b"],
      maxTokens: 1024,
      samplingParams: {},
    },
  ];
  config.router.provider = "Probe";
  config.router.model = "router";
  config.worker.provider = "Probe";
  config.worker.model = "worker-a";
  const create = async () => await App.create(config);
  const app = await create();
  await importSeed(app.store, resolve("teams/developer"));
  const task = async (definition = "coding", objective = "Pizza verification") => {
    const trigger = (await app.submitConsole({ text: objective })).trigger;
    return (await app.routerTools.startTask({
      sessionId: "router",
      runId: "fixture",
      toolCallId: `start-${trigger.id}`,
      triggerIds: [trigger.id],
      definition,
      objective,
    })).taskId;
  };
  return {
    app,
    config,
    create,
    dir,
    requests,
    headers,
    task,
    remote,
    async close() {
      await app.stop();
      await remote.close();
      await removeTempDir(dir);
    },
  };
}
