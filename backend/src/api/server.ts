import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { readFileSync, existsSync, statSync } from "node:fs";
import { join, extname, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { App } from "../app.js";
import { parseListen } from "../config.js";
import { newId } from "../ids.js";
import { HttpError, readBody, parseBody } from "../channels/http.js";
import type { FeishuCredentialOverride } from "../channels/adapters/feishu.js";
import type {
  FeishuConfigUpdateInput,
  FeishuSetupCompleteInput,
} from "../channels/feishu-setup.js";
import { GoalWorkspaceError } from "../execution/goal-workspace.js";
import { SettingsError } from "../settings/store.js";
import { LlmClient } from "../llm/client.js";
import { MemoryError } from "../memory/service.js";
import { ZodError } from "zod";
import { ConsoleView } from "./console-view.js";
import { runSelfCheck } from "./self-check.js";
import {
  buildDayCalendar,
  buildWeekCalendar,
  listScheduleViews,
  scheduleView,
} from "./schedule-view.js";
import { expandOccurrences, normalizeRule } from "../scheduler/schedule-rules.js";
import type { ScheduleRuleInput, TaskAnswer } from "../types.js";
import {
  WorkspacePathError,
  workspaceFile,
  workspaceSnapshot,
  workspaceTree,
} from "./workspace-view.js";
import { logger } from "../logging/index.js";

type SseClient = { res: ServerResponse; id: string };

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

const __dirname = dirname(fileURLToPath(import.meta.url));

export class ApiServer {
  private readonly sseClients = new Set<SseClient>();
  private server: ReturnType<typeof createServer> | null = null;
  private readonly webRoot: string;
  private unsub: (() => void) | null = null;

  constructor(private readonly app: App) {
    this.webRoot = resolveWebRoot();
  }

  get url(): string {
    const address = this.server?.address();
    if (!address || typeof address === "string")
      throw new Error("Server is not listening");
    return `http://${formatHttpHost(address.address)}:${address.port}`;
  }

  async start(): Promise<void> {
    const { host, port } = parseListen(this.app.config.console.listen);
    this.unsub = this.app.events.on((event) => {
      this.broadcast("journal", event);
      this.broadcast("tasks", { at: event.createdAt });
    });

    this.server = createServer((req, res) => {
      void this.handle(req, res);
    });
    await new Promise<void>((resolve, reject) => {
      this.server!.once("error", reject);
      this.server!.listen(port, host, () => {
        const address = this.server!.address();
        const boundPort = address && typeof address !== "string" ? address.port : port;
        logger.info(`[api] listening on http://${formatHttpHost(host)}:${boundPort}`);
        logger.info(`[api] web root ${this.webRoot}`);
        resolve();
      });
    });
  }

  async stop(): Promise<void> {
    this.unsub?.();
    this.unsub = null;
    for (const c of this.sseClients) {
      c.res.end();
    }
    this.sseClients.clear();
    const server = this.server;
    this.server = null;
    if (server)
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
  }

  broadcast(event: string, data: unknown): void {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const c of this.sseClients) {
      c.res.write(payload);
    }
  }

  private async handle(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      const path = url.pathname;

      if (
        req.method === "POST" &&
        /^\/hooks\/(github|feishu|webhook)$/.test(path)
      ) {
        const name = path.split("/")[2] as "github" | "feishu" | "webhook";
        const raw = await readBody(req);
        const normalized = await this.app.adapters[name].receive(raw, req.headers);
        if ("challenge" in normalized || "ignored" in normalized)
          return json(res, 200, normalized);
        const accepted = await this.app.submitExternal(normalized);
        // Persisted before ACK. Model calls and outbound HTTP never hold this response open.
        json(res, 200, {
          ok: true,
          triggerId: accepted.trigger.id,
          duplicate: accepted.duplicate,
          route: accepted.decision,
        });
        void this.app.pump();
        return;
      }

      // Static + health before auth so SPA assets load; API still authorized.
      if (req.method === "GET" && path === "/health") {
        return json(res, 200, {
          ok: true,
          tasks: await this.app.store.tasks.countActive(),
          web: existsSync(join(this.webRoot, "index.html")),
        });
      }

      if (req.method === "GET" && !path.startsWith("/api/")) {
        return this.serveStatic(path, res);
      }

      if (!this.authorize(req, res)) return;
      if (["POST", "PUT", "DELETE", "PATCH"].includes(req.method ?? "")) {
        const origin = req.headers.origin;
        if (origin && !isSameOrigin(origin, req.headers.host))
          throw new HttpError(403, "Cross-origin writes are not allowed");
        if (
          req.method !== "DELETE" &&
          !String(req.headers["content-type"]).startsWith("application/json")
        )
          throw new HttpError(415, "Use application/json");
      }
      if (req.method === "GET" && path === "/api/settings")
        return json(res, 200, this.app.settings.snapshot());
      // Runtime configuration is read-only: it comes from backend/config.yaml.
      const settingsWrite =
        (req.method === "PUT" &&
          (path === "/api/settings/providers" ||
            path === "/api/settings/routing" ||
            /^\/api\/settings\/adapters\/(github|feishu|webhook)$/.test(path))) ||
        (req.method === "DELETE" &&
          /^\/api\/settings\/providers\/[^/]+$/.test(path));
      if (settingsWrite)
        throw new HttpError(
          405,
          "Configuration is read-only. Edit backend/config.yaml and restart the service.",
        );
      if (
        req.method === "GET" &&
        path === "/api/settings/adapters/feishu/status"
      )
        return json(res, 200, this.app.feishuConnection.snapshot());
      if (
        req.method === "POST" &&
        path === "/api/settings/adapters/feishu/reconnect"
      ) {
        await readJson(req);
        const config = this.app.settings.adapters.feishu;
        if (!config.enabled || config.receiveMode !== "websocket")
          throw new HttpError(409, "Enable Feishu WebSocket mode first");
        this.app.feishuConnection.reconnect();
        void this.app.feishuSetup.ensureEventSubscription();
        return json(res, 200, this.app.feishuConnection.snapshot());
      }
      if (
        req.method === "GET" &&
        path === "/api/settings/adapters/feishu/details"
      )
        return json(res, 200, await this.app.feishuSetup.details());
      if (
        req.method === "POST" &&
        path === "/api/settings/adapters/feishu/ensure-events"
      ) {
        await readJson(req);
        const config = this.app.settings.adapters.feishu;
        if (!config.enabled || config.receiveMode !== "websocket")
          throw new HttpError(409, "Enable Feishu WebSocket mode first");
        return json(
          res,
          200,
          await this.app.feishuSetup.ensureEventSubscription(undefined, true),
        );
      }
      if (
        req.method === "POST" &&
        path === "/api/settings/adapters/feishu/update"
      ) {
        const body = await readJson(req);
        return json(
          res,
          200,
          await this.app.feishuSetup.updateRules(
            body as unknown as FeishuConfigUpdateInput,
          ),
        );
      }
      if (
        req.method === "POST" &&
        path === "/api/settings/adapters/feishu/setup"
      ) {
        await readJson(req);
        return json(res, 200, await this.app.feishuSetup.start());
      }
      if (
        req.method === "GET" &&
        path === "/api/settings/adapters/feishu/setup/status"
      ) {
        const sessionId = url.searchParams.get("sessionId");
        if (!sessionId) throw new HttpError(400, "Missing setup session id");
        return json(res, 200, this.app.feishuSetup.status(sessionId));
      }
      if (
        req.method === "POST" &&
        path === "/api/settings/adapters/feishu/setup/complete"
      ) {
        const body = await readJson(req);
        return json(
          res,
          200,
          await this.app.feishuSetup.complete(
            body as unknown as FeishuSetupCompleteInput,
          ),
        );
      }
      if (
        req.method === "POST" &&
        path === "/api/settings/adapters/feishu/setup/cancel"
      ) {
        const body = await readJson(req);
        const sessionId = body.sessionId;
        if (typeof sessionId !== "string" || !sessionId)
          throw new HttpError(400, "Missing setup session id");
        this.app.feishuSetup.cancel(sessionId);
        return json(res, 200, { ok: true });
      }
      if (
        req.method === "POST" &&
        /^\/api\/settings\/adapters\/(github|feishu)\/test$/.test(path)
      ) {
        const body = await readJson(req);
        const name = path.split("/")[4] as "github" | "feishu";
        const started = Date.now();
        const result =
          name === "feishu"
            ? await this.app.adapters.feishu.testCredentials(
                body as FeishuCredentialOverride,
              )
            : await this.app.adapters.github.testCredentials();
        return json(res, 200, {
          ...result,
          latencyMs: Date.now() - started,
        });
      }
      if (
        req.method === "POST" &&
        /^\/api\/settings\/providers\/[^/]+\/(models|test)$/.test(path)
      ) {
        const provider = this.app.settings.provider(
          decodeURIComponent(path.split("/")[4]!),
        );
        const body = await readJson(req);
        const model = String(body.model ?? provider.models[0] ?? "");
        const client = new LlmClient({
          provider: provider.id,
          protocol: provider.protocol,
          baseUrl: provider.baseUrl,
          apiKey: provider.apiKey,
        });
        if (path.endsWith("/models"))
          return json(res, 200, { models: await client.models() });
        if (!model) throw new HttpError(400, "Select a model to test");
        const started = Date.now();
        await client.test(model);
        // Only connectivity and latency are returned. Provider output can echo credentials.
        return json(res, 200, {
          ok: true,
          latencyMs: Date.now() - started,
          model,
        });
      }

      if (
        req.method === "POST" &&
        /^\/api\/deliveries\/[^/]+\/resolve$/.test(path)
      ) {
        const id = path.split("/")[3]!;
        const body = await readJson(req);
        if (body.status !== "sent" && body.status !== "failed")
          throw new HttpError(400, "Confirm sent or failed");
        const changed = await this.app.store.deliveries.markStatus(
          id,
          "unknown",
          body.status,
        );
        if (!changed)
          return json(res, 409, {
            error: "Only an unknown delivery can be confirmed",
          });
        this.app.events.emit({
          scope: "system",
          kind: "delivery_resolved",
          summary: `Delivery ${id} confirmed ${body.status}`,
          payload: { deliveryId: id, status: body.status },
        });
        void this.app.delivery.flushPending();
        return json(res, 200, { ok: true });
      }

      const view = new ConsoleView(this.app);
      if (req.method === "GET" && path === "/api/overview") {
        return json(res, 200, await view.overview());
      }
      if (req.method === "GET" && /^\/api\/router\/runs\/run_[a-zA-Z0-9]+$/.test(path)) {
        const trace = await view.routerRun(path.split("/")[4]!);
        return json(res, trace ? 200 : 404, trace ?? { error: "not found" });
      }
      if (req.method === "GET" && path === "/api/messages") {
        const offset = Number(url.searchParams.get("offset") ?? 0);
        if (!Number.isSafeInteger(offset) || offset < 0) {
          return json(res, 400, {
            error: "offset must be a non-negative integer",
          });
        }
        const query = (url.searchParams.get("query") ?? "").trim();
        if (query.length > 200) {
          return json(res, 400, { error: "query must be at most 200 characters" });
        }
        return json(
          res,
          200,
          await view.messages(
            url.searchParams.get("source") || undefined,
            offset,
            query,
          ),
        );
      }
      if (req.method === "GET" && path.match(/^\/api\/tasks\/[^/]+\/flow$/)) {
        const flow = await view.taskFlow(path.split("/")[3]!);
        return json(res, flow ? 200 : 404, flow ?? { error: "not found" });
      }
      if (
        req.method === "GET" &&
        path.match(/^\/api\/tasks\/[^/]+\/workspace$/)
      ) {
        const task = await this.app.store.tasks.get(path.split("/")[3]!);
        if (!task) return json(res, 404, { error: "not found" });
        return json(res, 200, workspaceSnapshot(task));
      }
      if (
        req.method === "GET" &&
        path.match(/^\/api\/tasks\/[^/]+\/workspace\/tree$/)
      ) {
        const task = await this.app.store.tasks.get(path.split("/")[3]!);
        if (!task) return json(res, 404, { error: "not found" });
        return json(res, 200, workspaceTree(task));
      }
      if (
        req.method === "GET" &&
        path.match(/^\/api\/tasks\/[^/]+\/workspace\/file$/)
      ) {
        const task = await this.app.store.tasks.get(path.split("/")[3]!);
        if (!task) return json(res, 404, { error: "not found" });
        const candidate = url.searchParams.get("path");
        if (!candidate) return json(res, 400, { error: "path required" });
        const kind =
          url.searchParams.get("kind") === "change" ? "change" : "artifact";
        try {
          return json(
            res,
            200,
            workspaceFile(task, candidate, kind, url.searchParams.get("status")),
          );
        } catch (error) {
          if (error instanceof WorkspacePathError)
            return json(res, 403, { error: error.message });
          throw error;
        }
      }
      if (req.method === "GET" && path.match(/^\/api\/skills\/[^/]+$/)) {
        const name = decodeURIComponent(path.split("/")[3]!);
        const skill = (await this.app.store.catalog.listSkills())
          .find((s) => s.name === name);
        if (!skill) return json(res, 404, { error: "not found" });
        return json(res, 200, {
          ...skill,
          files: (await this.app.store.catalog.getSkillFiles(name)).map((f) => ({
            path: f.path,
            content: f.content.subarray(0, 262144).toString("utf8"),
            truncated: f.content.length > 262144,
          })),
        });
      }

      if (req.method === "GET" && path === "/api/tasks") {
        const traceId = url.searchParams.get("traceId") ?? undefined;
        if (traceId) {
          const tasks = await this.app.store.tasks.listByTraceId(traceId);
          return json(res, 200, {
            tasks,
            total: tasks.length,
            offset: 0,
            limit: tasks.length,
          });
        }
        const offset = Number(url.searchParams.get("offset") ?? 0);
        const limit = Number(url.searchParams.get("limit") ?? 20);
        if (
          !Number.isSafeInteger(offset) ||
          offset < 0 ||
          !Number.isSafeInteger(limit) ||
          limit < 1 ||
          limit > 100
        ) {
          return json(res, 400, {
            error: "offset must be non-negative and limit must be 1..100",
          });
        }
        return json(
          res,
          200,
          await view.taskList({
            status: url.searchParams.get("status") ?? undefined,
            q: url.searchParams.get("q") ?? undefined,
            source: url.searchParams.get("source") ?? undefined,
            worker: url.searchParams.get("worker") ?? undefined,
            offset,
            limit,
          }),
        );
      }

      if (req.method === "GET" && path === "/api/tasks/graph") {
        return json(res, 200, await view.taskGraph());
      }

      if (
        req.method === "GET" &&
        path.match(/^\/api\/tasks\/[^/]+\/graph$/)
      ) {
        const graph = await view.taskGraph(path.split("/")[3]!);
        return json(res, graph ? 200 : 404, graph ?? { error: "not found" });
      }

      if (req.method === "GET" && path.match(/^\/api\/tasks\/[^/]+$/)) {
        const id = path.split("/")[3]!;
        const task = await this.app.store.tasks.get(id);
        if (!task) return json(res, 404, { error: "not found" });
        const [inbox, op, journal, origin] = await Promise.all([
          this.app.store.inbox.listPending(id),
          this.app.store.operations.findActiveForTask(id),
          this.app.events.list(id, 200),
          this.app.store.triggers.get(task.originTriggerId),
        ]);
        return json(res, 200, { task, inbox, operation: op, journal, origin });
      }

      if (
        req.method === "POST" &&
        path.match(/^\/api\/tasks\/[^/]+\/timing-analysis$/)
      ) {
        const id = path.split("/")[3]!;
        const body = await readJson(req);
        const record = await this.app.timingAnalysis.analyze(
          id,
          body.includeTrace === true,
        );
        return json(res, 200, { analysis: record });
      }

      if (
        req.method === "GET" &&
        path.match(/^\/api\/tasks\/[^/]+\/timing-analyses$/)
      ) {
        const id = path.split("/")[3]!;
        const task = await this.app.store.tasks.get(id);
        if (!task) return json(res, 404, { error: "not found" });
        return json(res, 200, {
          analyses: await this.app.store.taskTimingAnalyses.listByTask(id),
        });
      }

      if (
        req.method === "POST" &&
        path.match(/^\/api\/tasks\/[^/]+\/cost-analysis$/)
      ) {
        const id = path.split("/")[3]!;
        const body = await readJson(req);
        const record = await this.app.costAnalysis.analyze(
          id,
          body.includeTrace === true,
        );
        return json(res, 200, { analysis: record });
      }

      if (
        req.method === "GET" &&
        path.match(/^\/api\/tasks\/[^/]+\/cost-analyses$/)
      ) {
        const id = path.split("/")[3]!;
        const task = await this.app.store.tasks.get(id);
        if (!task) return json(res, 404, { error: "not found" });
        return json(res, 200, {
          analyses: await this.app.store.taskCostAnalyses.listByTask(id),
        });
      }

      if (req.method === "POST" && path === "/api/tasks") {
        const body = await readJson(req);
        const text = String(body.text ?? body.objective ?? "").trim();
        if (!text) return json(res, 400, { error: "text required" });
        let workingDir: string | undefined;
        const rawWorkingDir = body.workingDir;
        if (rawWorkingDir !== undefined && rawWorkingDir !== null) {
          const requested = String(rawWorkingDir).trim();
          if (requested) {
            try {
              workingDir = await this.app.goalWorkspaces.validateWorkingDir(requested);
            } catch (error) {
              if (error instanceof GoalWorkspaceError)
                return json(res, 400, { error: error.message });
              throw error;
            }
          }
        }
        const result = await this.app.createGoal({ text, workingDir });
        void this.app.pump();
        return json(res, 201, result);
      }

      if (
        req.method === "POST" &&
        path.match(/^\/api\/tasks\/[^/]+\/continue$/)
      ) {
        const taskId = path.split("/")[3]!;
        const body = await readJson(req);
        const objective =
          typeof body.objective === "string" ? body.objective.trim() : "";
        const result = await this.app.continueTask({
          sourceTaskId: taskId,
          objective: objective || undefined,
        });
        void this.app.pump();
        return json(res, 201, result);
      }

      if (
        req.method === "POST" &&
        path.match(/^\/api\/tasks\/[^/]+\/handoff$/)
      ) {
        const taskId = path.split("/")[3]!;
        const body = await readJson(req);
        const result = await this.app.createHandoffTask({
          sourceTaskId: taskId,
          targetDefinition:
            typeof body.targetDefinition === "string" ? body.targetDefinition : undefined,
          artifactIndex:
            typeof body.artifactIndex === "number" ? body.artifactIndex : undefined,
          objective: typeof body.objective === "string" ? body.objective : undefined,
        });
        void this.app.pump();
        return json(res, result.created ? 201 : 200, result);
      }

      if (
        req.method === "POST" &&
        path.match(/^\/api\/tasks\/[^/]+\/confirm$/)
      ) {
        const taskId = path.split("/")[3]!;
        await readJson(req);
        const task = await this.app.confirmTask(taskId);
        void this.app.pump();
        return json(res, 200, task);
      }

      if (
        req.method === "POST" &&
        path.match(/^\/api\/tasks\/[^/]+\/answers$/)
      ) {
        const taskId = path.split("/")[3]!;
        const body = await readJson(req);
        const result = await this.app.submitTaskAnswers({
          taskId,
          answers: (Array.isArray(body.answers) ? body.answers : []) as TaskAnswer[],
        });
        void this.app.pump();
        return json(res, 200, result);
      }

      if (
        req.method === "POST" &&
        path.match(/^\/api\/tasks\/[^/]+\/messages$/)
      ) {
        const taskId = path.split("/")[3]!;
        const body = await readJson(req);
        const text = String(body.text ?? "");
        if (!text) return json(res, 400, { error: "text required" });
        const result = await this.app.submitConsole({
          text,
          taskId,
          steer: !!body.steer,
        });
        void this.app.pump();
        return json(res, 201, result);
      }

      if (req.method === "POST" && path.match(/^\/api\/tasks\/[^/]+\/stop$/)) {
        const taskId = path.split("/")[3]!;
        const result = await this.app.submitConsole({
          text: `/stop ${taskId}`,
          stopTaskId: taskId,
        });
        void this.app.pump();
        return json(res, 200, result);
      }

      if (req.method === "GET" && path === "/api/router") {
        const [items, journal] = await Promise.all([
          this.app.store.inbox.listPending("router"),
          this.app.events.list("router", 100),
        ]);
        return json(res, 200, { items, journal });
      }

      if (req.method === "POST" && path === "/api/router/messages") {
        const body = await readJson(req);
        const text = String(body.text ?? "");
        if (!text) return json(res, 400, { error: "text required" });
        const result = await this.app.submitConsole({
          text,
          threadId: "console:router",
        });
        void this.app.pump();
        return json(res, 201, result);
      }

      if (req.method === "GET" && path === "/api/definitions") {
        return json(res, 200, {
          definitions: await this.app.enabledDefinitions(),
        });
      }

      if (req.method === "GET" && path === "/api/mcp/servers") {
        await this.app.mcp.initialize();
        return json(res, 200, { servers: this.app.mcp.listServers() });
      }

      if (req.method === "GET" && path === "/api/skills") {
        return json(res, 200, { skills: await this.app.store.catalog.listSkills() });
      }

      if (req.method === "GET" && path === "/api/deliveries") {
        const channel = url.searchParams.get("channel") ?? "console";
        const target = url.searchParams.get("target");
        if (target) {
          return json(res, 200, {
            deliveries: await this.app.store.deliveries.listByTarget(channel, target),
          });
        }
        return json(res, 200, {
          deliveries: await this.app.store.deliveries.listPending(),
        });
      }

      if (req.method === "GET" && path === "/api/journal") {
        const scope = url.searchParams.get("scope") ?? undefined;
        return json(res, 200, {
          events: await this.app.events.list(scope, 200),
        });
      }

      if (req.method === "GET" && path === "/api/pending") {
        return json(res, 200, {
          operations: await this.app.store.operations.listUnknown(),
          deliveries: await this.app.store.deliveries.listUnknown(),
        });
      }

      if (
        req.method === "POST" &&
        path.match(/^\/api\/operations\/[^/]+\/confirm$/)
      ) {
        const id = path.split("/")[3]!;
        const body = await readJson(req);
        const status = body.status === "succeeded" ? "succeeded" : "failed";
        const ok = await this.app.store.operations.finish(
          id,
          ["unknown"],
          status,
          body.exitCode == null ? null : Number(body.exitCode),
        );
        return json(res, ok ? 200 : 409, { ok });
      }

      if (req.method === "GET" && path === "/api/system") {
        return json(res, 200, {
          dataRoot: this.app.paths.root,
          listen: this.app.config.console.listen,
          maxActiveTasks: this.app.config.instance.max_active_tasks,
          activeTasks: await this.app.store.tasks.countActive(),
          openTasks: (await this.app.store.tasks.listOpen()).length,
          unknownOps: (await this.app.store.operations.listUnknown()).length,
          pendingDeliveries: (await this.app.store.deliveries.listPending()).length,
          definitions: (await this.app.enabledDefinitions()).length,
          skills: (await this.app.store.catalog.listSkills()).length,
          agent: this.app.agentMode,
          engine: this.app.engineMode,
          agentType: this.app.engineMode,
        });
      }

      if (req.method === "POST" && path === "/api/system/self-check") {
        await readJson(req);
        return json(res, 200, await runSelfCheck(this.app));
      }

      if (req.method === "GET" && path === "/api/events") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        });
        const client = { res, id: newId("sse") };
        this.sseClients.add(client);
        res.write(
          `event: ready\ndata: ${JSON.stringify({ id: client.id })}\n\n`,
        );
        req.on("close", () => this.sseClients.delete(client));
        return;
      }

      if (req.method === "GET" && path === "/api/schedules") {
        return json(res, 200, {
          schedules: await listScheduleViews(this.app.store),
        });
      }

      if (req.method === "POST" && path === "/api/schedules") {
        const body = await readJson(req);
        const name = String(body.name ?? "").trim();
        const prompt = String(body.prompt ?? "").trim();
        if (!name || !prompt) throw new HttpError(400, "name and prompt required");
        const rule = readRule(body.rule);
        const schedule = await this.app.store.schedules.insert({
          name,
          prompt,
          rule,
          enabled: body.enabled !== false,
        });
        this.app.events.emit({
          scope: "system",
          kind: "scheduled",
          summary: `Scheduled task created: ${name}`,
          payload: { scheduleId: schedule.id },
        });
        return json(res, 201, { schedule: scheduleView(schedule) });
      }

      if (req.method === "POST" && path === "/api/schedules/preview") {
        const body = await readJson(req);
        const rule = readRule(body.rule);
        const now = new Date();
        const horizon = new Date(now.getTime() + 366 * 24 * 60 * 60 * 1000).toISOString();
        return json(res, 200, {
          times: expandOccurrences(rule, now.toISOString(), horizon, 5),
        });
      }

      const scheduleItem = path.match(/^\/api\/schedules\/([^/]+)$/);
      if (scheduleItem && req.method === "PUT") {
        const id = decodeURIComponent(scheduleItem[1]!);
        const current = await this.app.store.schedules.get(id);
        if (!current) return json(res, 404, { error: "not found" });
        const body = await readJson(req);
        const patch: {
          name?: string;
          prompt?: string;
          rule?: ScheduleRuleInput;
          enabled?: boolean;
        } = {};
        if (body.name !== undefined) {
          const name = String(body.name).trim();
          if (!name) throw new HttpError(400, "name required");
          patch.name = name;
        }
        if (body.prompt !== undefined) {
          const prompt = String(body.prompt).trim();
          if (!prompt) throw new HttpError(400, "prompt required");
          patch.prompt = prompt;
        }
        if (body.rule !== undefined) patch.rule = readRule(body.rule);
        if (body.enabled !== undefined) {
          if (typeof body.enabled !== "boolean")
            throw new HttpError(400, "enabled must be boolean");
          patch.enabled = body.enabled;
        }
        const updated = await this.app.store.schedules.update(id, patch);
        return json(res, 200, { schedule: scheduleView(updated ?? current) });
      }

      const scheduleEnable = path.match(/^\/api\/schedules\/([^/]+)\/enable$/);
      if (scheduleEnable && req.method === "POST") {
        const id = decodeURIComponent(scheduleEnable[1]!);
        const body = await readJson(req);
        if (typeof body.enabled !== "boolean")
          throw new HttpError(400, "enabled must be boolean");
        const updated = await this.app.store.schedules.update(id, {
          enabled: body.enabled,
        });
        if (!updated) return json(res, 404, { error: "not found" });
        return json(res, 200, { schedule: scheduleView(updated) });
      }

      const scheduleRun = path.match(/^\/api\/schedules\/([^/]+)\/run$/);
      if (scheduleRun && req.method === "POST") {
        const id = decodeURIComponent(scheduleRun[1]!);
        const schedule = await this.app.store.schedules.get(id);
        if (!schedule || schedule.archived)
          return json(res, 404, { error: "not found" });
        const scheduledAt = new Date().toISOString();
        const occurrence = await this.app.store.scheduleOccurrences.reserve({
          scheduleId: id,
          scheduledAt,
        });
        if (!occurrence)
          throw new HttpError(409, "schedule is already triggering");
        try {
          const result = await this.app.submitScheduled({
            scheduleId: id,
            scheduledAt,
            text: schedule.prompt,
          });
          await this.app.store.scheduleOccurrences.attachTask(
            occurrence.id,
            result.trigger.id,
          );
          return json(res, 201, {
            occurrenceId: occurrence.id,
            scheduledAt,
            triggerId: result.trigger.id,
          });
        } catch (error) {
          await this.app.store.scheduleOccurrences.finish(
            occurrence.id,
            "failed",
            String(error),
          );
          throw error;
        }
      }

      if (scheduleItem && req.method === "DELETE") {
        const id = decodeURIComponent(scheduleItem[1]!);
        const archived = await this.app.store.schedules.archive(id);
        if (!archived) return json(res, 404, { error: "not found" });
        this.app.events.emit({
          scope: "system",
          kind: "scheduled",
          summary: `Scheduled task archived: ${id}`,
          payload: { scheduleId: id },
        });
        return json(res, 200, { ok: true });
      }

      if (req.method === "GET" && path === "/api/calendar") {
        const view = url.searchParams.get("view") ?? "day";
        const timeZone =
          url.searchParams.get("timeZone") ??
          Intl.DateTimeFormat().resolvedOptions().timeZone;
        const date =
          url.searchParams.get("date") ??
          new Intl.DateTimeFormat("en-CA", {
            timeZone,
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
          }).format(new Date());
        if (view === "day")
          return json(res, 200, await buildDayCalendar(this.app.store, date, timeZone));
        if (view === "week")
          return json(res, 200, await buildWeekCalendar(this.app.store, date, timeZone));
        throw new HttpError(400, "view must be day or week");
      }

      if (req.method === "GET" && path === "/api/memories") {
        const workspaceKey = this.app.memory.resolveWorkspaceKey(
          url.searchParams.get("workspaceKey") ?? undefined,
        );
        return json(res, 200, {
          workspaces: await this.app.memory.listWorkspaces(),
          workspaceKey,
          memories: await this.app.memory.list({ workspaceKey }),
        });
      }

      if (req.method === "POST" && path === "/api/memories") {
        const body = await readJson(req);
        const key = String(body.key ?? "").trim();
        const content = String(body.content ?? "").trim();
        if (!key || !content)
          throw new HttpError(400, "key and content required");
        const rawKind = body.kind === undefined ? undefined : String(body.kind);
        if (
          rawKind !== undefined &&
          rawKind !== "fact" &&
          rawKind !== "decision" &&
          rawKind !== "pitfall"
        )
          throw new HttpError(400, "kind must be fact, decision or pitfall");
        const memory = await this.app.memory.create({
          workspaceKey: this.app.memory.resolveWorkspaceKey(
            body.workspaceKey === undefined
              ? undefined
              : String(body.workspaceKey),
          ),
          key,
          title: body.title === undefined ? undefined : String(body.title),
          content,
          source: "console",
          kind: rawKind,
          importance: Number(body.importance ?? 5),
        });
        return json(res, 201, { memory });
      }

      const memoryItem = path.match(/^\/api\/memories\/([^/]+)$/);
      if (memoryItem && req.method === "PUT") {
        const body = await readJson(req);
        const patch: {
          key?: string;
          title?: string;
          content?: string;
          importance?: number;
        } = {};
        if (body.key !== undefined) patch.key = String(body.key);
        if (body.title !== undefined) patch.title = String(body.title);
        if (body.content !== undefined) patch.content = String(body.content);
        if (body.importance !== undefined)
          patch.importance = Number(body.importance);
        const memory = await this.app.memory.update({
          workspaceKey: this.app.memory.resolveWorkspaceKey(
            body.workspaceKey === undefined
              ? undefined
              : String(body.workspaceKey),
          ),
          id: decodeURIComponent(memoryItem[1]!),
          ...patch,
        });
        if (!memory) return json(res, 404, { error: "not found" });
        return json(res, 200, { memory });
      }
      if (memoryItem && req.method === "DELETE") {
        const removed = await this.app.memory.remove({
          workspaceKey: this.app.memory.resolveWorkspaceKey(
            url.searchParams.get("workspaceKey") ?? undefined,
          ),
          id: decodeURIComponent(memoryItem[1]!),
        });
        if (!removed) return json(res, 404, { error: "not found" });
        return json(res, 200, { ok: true });
      }

      json(res, 404, { error: "not found" });
    } catch (err) {
      const status =
        err instanceof HttpError ||
        err instanceof SettingsError ||
        err instanceof MemoryError
          ? err.status
          : err instanceof ZodError || err instanceof SyntaxError
            ? 400
            : 500;
      const message =
        err instanceof ZodError
          ? err.issues
              .map((i) => `${i.path.join(".")}: ${i.message}`)
              .join("; ")
          : this.app.settings.redact(String(err));
      if (status >= 500) logger.error("[api]", message);
      if (!res.headersSent) json(res, status, { error: message });
    }
  }

  private serveStatic(urlPath: string, res: ServerResponse): void {
    const safe = urlPath === "/" ? "/index.html" : urlPath;
    const filePath = resolve(this.webRoot, "." + safe);
    if (!filePath.startsWith(this.webRoot)) {
      json(res, 403, { error: "forbidden" });
      return;
    }

    let target = filePath;
    if (!existsSync(target) || statSync(target).isDirectory()) {
      // SPA fallback
      target = join(this.webRoot, "index.html");
    }
    if (!existsSync(target)) {
      res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(
        "Web console not built. Run: npm run build:frontend\nAPI is available under /api/*",
      );
      return;
    }

    const ext = extname(target);
    const body = readFileSync(target);
    res.writeHead(200, {
      "Content-Type": MIME[ext] ?? "application/octet-stream",
      "Cache-Control": ext === ".html" ? "no-cache" : "public, max-age=3600",
    });
    res.end(body);
  }

  private authorize(req: IncomingMessage, res: ServerResponse): boolean {
    const host = req.socket.localAddress ?? "";
    const isLoopback =
      host === "127.0.0.1" || host === "::1" || host === "::ffff:127.0.0.1";
    const token = this.app.config.console.admin_token;
    if (isLoopback && !token) return true;
    if (!token) {
      json(res, 403, { error: "admin token required for non-loopback" });
      return false;
    }
    const header = req.headers.authorization ?? "";
    const got = header.startsWith("Bearer ") ? header.slice(7) : "";
    if (got !== token) {
      json(res, 401, { error: "unauthorized" });
      return false;
    }
    return true;
  }
}

function readRule(value: unknown): ScheduleRuleInput {
  try {
    return normalizeRule(value);
  } catch (error) {
    throw new HttpError(
      400,
      error instanceof Error ? error.message : "invalid schedule rule",
    );
  }
}

function isSameOrigin(origin: string, host: string | undefined): boolean {
  if (origin === "null") return false;
  try {
    return new URL(origin).host.toLowerCase() === host?.toLowerCase();
  } catch {
    return false;
  }
}

function formatHttpHost(host: string): string {
  return host.includes(":") ? `[${host}]` : host;
}

function resolveWebRoot(): string {
  const candidates = [
    resolve(__dirname, "../frontend"),
    resolve(__dirname, "../../dist/frontend"),
    resolve(process.cwd(), "backend/dist/frontend"),
    resolve(process.cwd(), "dist/frontend"),
  ];
  for (const c of candidates) {
    if (existsSync(join(c, "index.html"))) return c;
  }
  return candidates[0]!;
}

function json(res: ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Length": Buffer.byteLength(data),
  });
  res.end(data);
}

async function readJson(
  req: IncomingMessage,
): Promise<Record<string, unknown>> {
  const raw = await readBody(req);
  return raw.length ? parseBody(raw) : {};
}
