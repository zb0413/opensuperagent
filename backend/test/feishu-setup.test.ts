import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  temporaryApp,
  httpServer,
  jsonBody,
  eventually,
} from "./helpers/harness.js";
import type {
  FeishuSetupAppConfig,
  RegisterAppFn,
} from "../src/channels/feishu-setup.js";
import { describeFeishuError } from "../src/channels/feishu-errors.js";
import { createRedactor } from "../src/logging/index.js";

const APP_ID = "cli_a1b2c3d4e5f6a7b8";

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function post<T = any>(url: string, path: string, body: unknown): Promise<T> {
  const response = await fetch(url + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  assert.equal(response.status, 200, text);
  return JSON.parse(text) as T;
}

describe("Feishu one-click setup", () => {
  it("creates an app, saves credentials, reconnects and redacts the secret", async (t) => {
    const requestedAppIds: string[] = [];
    const remote = await httpServer(async (req, res) => {
      res.setHeader("Content-Type", "application/json");
      if (req.url?.includes("tenant_access_token")) {
        const body = await jsonBody(req);
        requestedAppIds.push(String(body.app_id));
        res.end(
          JSON.stringify({
            code: 0,
            tenant_access_token: "temporary-token",
            expire: 7200,
          }),
        );
      } else if (req.url?.includes("/chats")) {
        res.end(
          JSON.stringify({
            code: 0,
            data: {
              items: [{ chat_id: "oc_release", name: "Release room" }],
              has_more: false,
            },
          }),
        );
      } else res.end(JSON.stringify({ code: 0 }));
    });
    const configured: FeishuSetupAppConfig[] = [];
    let requestedScopes: string[] = [];
    const registerApp = (async (
      options: Parameters<RegisterAppFn>[0],
    ) => {
      requestedScopes = [...(options.addons?.scopes?.tenant ?? [])];
      options.onQRCodeReady({
        url: "https://accounts.feishu.cn/verify?user_code=ABC",
        expireIn: 600,
      });
      await delay(25);
      return {
        client_id: APP_ID,
        client_secret: "new-app-secret",
        user_info: { tenant_brand: "feishu" },
      };
    }) as RegisterAppFn;
    const h = await temporaryApp(
      undefined,
      (c) => {
        c.connections = {
          ...(c.connections ?? {}),
          feishu: { apiBaseUrl: remote.url },
        } as any;
      },
      {
        registerApp,
        configureApp: async (input) => {
          configured.push(input);
        },
      },
    );
    await h.api.start();
    t.after(async () => {
      await h.close();
      await remote.close();
    });

    const start = await post<{
      sessionId: string;
      status: string;
      url?: string;
      chats?: { id: string; name: string }[];
      warning?: string;
    }>(h.api.url, "/api/settings/adapters/feishu/setup", {});
    assert.equal(start.status, "waiting_scan");
    assert.match(String(start.url), /accounts\.feishu\.cn/);
    assert.ok(!JSON.stringify(start).includes("new-app-secret"));

    let session = start;
    for (let i = 0; i < 60; i++) {
      if (session.status === "ready" || session.status === "failed") break;
      await delay(25);
      const response = await fetch(
        `${h.api.url}/api/settings/adapters/feishu/setup/status?sessionId=${start.sessionId}`,
      );
      assert.equal(response.status, 200);
      session = await response.json();
    }
    assert.equal(session.status, "ready");
    assert.deepEqual(session.chats, [
      { id: "oc_release", name: "Release room" },
    ]);
    assert.equal(configured.length, 1);
    assert.equal(configured[0]?.appId, APP_ID);
    assert.deepEqual(requestedAppIds, [APP_ID]);
    assert.ok(requestedScopes.includes("im:chat:readonly"));

    const done = await post<{ status: string }>(
      h.api.url,
      "/api/settings/adapters/feishu/setup/complete",
      { sessionId: start.sessionId, chats: ["oc_release"] },
    );
    assert.equal(done.status, "completed");
    assert.equal(h.app.settings.adapters.feishu.enabled, true);
    assert.equal(h.app.settings.adapters.feishu.appSecret, "new-app-secret");
    assert.deepEqual(h.app.settings.adapters.feishu.chats, ["oc_release"]);

    const settingsText = await (
      await fetch(`${h.api.url}/api/settings`)
    ).text();
    assert.ok(!settingsText.includes("new-app-secret"));
    const connection = await (
      await fetch(`${h.api.url}/api/settings/adapters/feishu/status`)
    ).json();
    assert.equal(connection.enabled, true);
    assert.equal(connection.mode, "websocket");
  });

  it("completes a direct-message-only setup when no group is accessible", async (t) => {
    const remote = await httpServer(async (req, res) => {
      res.setHeader("Content-Type", "application/json");
      if (req.url?.includes("tenant_access_token")) {
        res.end(
          JSON.stringify({
            code: 0,
            tenant_access_token: "temporary-token",
            expire: 7200,
          }),
        );
      } else if (req.url?.includes("/chats")) {
        res.end(JSON.stringify({ code: 0, data: { items: [], has_more: false } }));
      } else res.end(JSON.stringify({ code: 0 }));
    });
    const registerApp = (async (
      options: Parameters<RegisterAppFn>[0],
    ) => {
      options.onQRCodeReady({
        url: "https://accounts.feishu.cn/verify?user_code=ABC",
        expireIn: 600,
      });
      await delay(25);
      return {
        client_id: APP_ID,
        client_secret: "p2p-app-secret",
        user_info: { tenant_brand: "feishu" },
      };
    }) as RegisterAppFn;
    const h = await temporaryApp(
      undefined,
      (c) => {
        c.connections = {
          ...(c.connections ?? {}),
          feishu: { apiBaseUrl: remote.url },
        } as any;
      },
      { registerApp, configureApp: async () => {} },
    );
    await h.api.start();
    t.after(async () => {
      await h.close();
      await remote.close();
    });
    const start = await post<{
      sessionId: string;
      status: string;
      chats?: { id: string; name: string }[];
      warning?: string;
    }>(h.api.url, "/api/settings/adapters/feishu/setup", {});
    let session = start;
    for (let i = 0; i < 60; i++) {
      if (session.status === "ready" || session.status === "failed") break;
      await delay(25);
      session = await (
        await fetch(
          `${h.api.url}/api/settings/adapters/feishu/setup/status?sessionId=${start.sessionId}`,
        )
      ).json();
    }
    assert.equal(session.status, "ready");
    assert.deepEqual(session.chats, []);
    const rejected = await fetch(
      `${h.api.url}/api/settings/adapters/feishu/setup/complete`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: start.sessionId, chats: [] }),
      },
    );
    assert.equal(rejected.status, 400);
    const done = await post<{ status: string }>(
      h.api.url,
      "/api/settings/adapters/feishu/setup/complete",
      { sessionId: start.sessionId, chats: [], allowP2P: true },
    );
    assert.equal(done.status, "completed");
    assert.deepEqual(h.app.settings.adapters.feishu.chats, []);
    assert.equal(h.app.settings.adapters.feishu.allowP2P, true);
  });

  it("still completes when automatic event subscription setup is denied", async (t) => {
    const remote = await httpServer(async (req, res) => {
      res.setHeader("Content-Type", "application/json");
      if (req.url?.includes("tenant_access_token")) {
        res.end(
          JSON.stringify({
            code: 0,
            tenant_access_token: "temporary-token",
            expire: 7200,
          }),
        );
      } else if (req.url?.includes("/chats")) {
        res.end(
          JSON.stringify({
            code: 0,
            data: {
              items: [{ chat_id: "oc_release", name: "Release room" }],
              has_more: false,
            },
          }),
        );
      } else res.end(JSON.stringify({ code: 0 }));
    });
    const registerApp = (async (
      options: Parameters<RegisterAppFn>[0],
    ) => {
      options.onQRCodeReady({
        url: "https://accounts.feishu.cn/verify?user_code=ABC",
        expireIn: 600,
      });
      await delay(25);
      return {
        client_id: APP_ID,
        client_secret: "new-app-secret",
        user_info: { tenant_brand: "feishu" },
      };
    }) as RegisterAppFn;
    const h = await temporaryApp(
      undefined,
      (c) => {
        c.connections = {
          ...(c.connections ?? {}),
          feishu: { apiBaseUrl: remote.url },
        } as any;
      },
      {
        registerApp,
        configureApp: async () => {
          throw { code: 99991672, message: "Sensitive provider detail" };
        },
      },
    );
    await h.api.start();
    t.after(async () => {
      await h.close();
      await remote.close();
    });
    const start = await post<{
      sessionId: string;
      status: string;
      chats?: { id: string; name: string }[];
      warning?: string;
    }>(h.api.url, "/api/settings/adapters/feishu/setup", {});
    let session = start;
    for (let i = 0; i < 60; i++) {
      if (session.status === "ready" || session.status === "failed") break;
      await delay(25);
      session = await (
        await fetch(
          `${h.api.url}/api/settings/adapters/feishu/setup/status?sessionId=${start.sessionId}`,
        )
      ).json();
    }
    assert.equal(session.status, "ready");
    assert.equal(session.warning, "event_subscription");
    const done = await post<{ status: string; warning?: string }>(
      h.api.url,
      "/api/settings/adapters/feishu/setup/complete",
      { sessionId: start.sessionId, chats: ["oc_release"], allowP2P: true },
    );
    assert.equal(done.status, "completed");
    assert.equal(done.warning, "event_subscription");
    assert.equal(h.app.settings.adapters.feishu.enabled, true);
    assert.equal(h.app.settings.adapters.feishu.allowP2P, true);
  });

  it("reports a registration failure without exposing provider details", async (t) => {
    const registerApp = (async () => {
      throw {
        code: "access_denied",
        description: "Sensitive platform detail",
      };
    }) as RegisterAppFn;
    const h = await temporaryApp(undefined, undefined, {
      registerApp,
      qrWaitMs: 1000,
    });
    await h.api.start();
    t.after(() => h.close());
    const response = await fetch(
      `${h.api.url}/api/settings/adapters/feishu/setup`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      },
    );
    assert.equal(response.status, 400);
    const text = await response.text();
    assert.match(text, /access_denied/);
    assert.ok(!text.includes("Sensitive platform detail"));
  });

  it("times out when the verification link is not returned", async (t) => {
    const registerApp = (async () => await new Promise<never>(() => {})) as RegisterAppFn;
    const h = await temporaryApp(undefined, undefined, {
      registerApp,
      qrWaitMs: 40,
    });
    await h.api.start();
    t.after(() => h.close());
    const response = await fetch(
      `${h.api.url}/api/settings/adapters/feishu/setup`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      },
    );
    assert.equal(response.status, 504);
    assert.match(await response.text(), /verification link timed out/);
  });

  it("cancels a pending registration", async (t) => {
    let aborted = false;
    const registerApp = (async (options: Parameters<RegisterAppFn>[0]) => {
      options.onQRCodeReady({
        url: "https://accounts.feishu.cn/verify?user_code=XYZ",
        expireIn: 600,
      });
      options.signal?.addEventListener("abort", () => {
        aborted = true;
      });
      await new Promise<never>((_, reject) => {
        options.signal?.addEventListener("abort", () =>
          reject({ code: "abort", description: "Registration aborted" }),
        );
      });
      return { client_id: APP_ID, client_secret: "unused" };
    }) as RegisterAppFn;
    const h = await temporaryApp(undefined, undefined, { registerApp });
    await h.api.start();
    t.after(() => h.close());
    const start = await post<{ sessionId: string }>(
      h.api.url,
      "/api/settings/adapters/feishu/setup",
      {},
    );
    await post(h.api.url, "/api/settings/adapters/feishu/setup/cancel", {
      sessionId: start.sessionId,
    });
    await delay(20);
    assert.equal(aborted, true);
    const response = await fetch(
      `${h.api.url}/api/settings/adapters/feishu/setup/status?sessionId=${start.sessionId}`,
    );
    const session = await response.json();
    assert.equal(session.status, "cancelled");
  });

  it("extracts nested Feishu error details without leaking request data", () => {
    const error = [
      {
        message: "Request failed with status code 400",
        config: { headers: { Authorization: "Bearer secret-token" } },
      },
      {
        code: 99991672,
        response: {
          data: {
            msg: "Access denied. Open https://open.feishu.cn/app/123/auth?q=im:chat:readonly to grant the scope.",
          },
        },
        request: { data: "secret-token" },
      },
    ];
    const text = describeFeishuError(error, (value) => value);
    assert.match(text, /99991672/);
    assert.match(text, /Access denied/);
    assert.match(text, /https:\/\/open\.feishu\.cn/);
    assert.doesNotMatch(text, /secret-token|Bearer|Authorization/);
    assert.doesNotMatch(text, /Request failed with status code/);
    const redacted = describeFeishuError(
      { code: 99991672, msg: "token=secret-token is invalid" },
      (value) => createRedactor({ secrets: ["secret-token"] }).text(value),
    );
    assert.ok(!redacted.includes("secret-token"));
  });

  it("degrades chat listing business errors into a ready session with details", async (t) => {
    const remote = await httpServer(async (req, res) => {
      res.setHeader("Content-Type", "application/json");
      if (req.url?.includes("tenant_access_token")) {
        res.end(
          JSON.stringify({
            code: 0,
            tenant_access_token: "temporary-token",
            expire: 7200,
          }),
        );
      } else if (req.url?.includes("/chats")) {
        res.end(
          JSON.stringify({
            code: 99991672,
            msg: "Access denied. Grant im:chat:readonly for this app.",
          }),
        );
      } else res.end(JSON.stringify({ code: 0 }));
    });
    const registerApp = (async (
      options: Parameters<RegisterAppFn>[0],
    ) => {
      options.onQRCodeReady({
        url: "https://accounts.feishu.cn/verify?user_code=ABC",
        expireIn: 600,
      });
      await delay(25);
      return {
        client_id: APP_ID,
        client_secret: "new-app-secret",
        user_info: { tenant_brand: "feishu" },
      };
    }) as RegisterAppFn;
    const h = await temporaryApp(
      undefined,
      (c) => {
        c.connections = {
          ...(c.connections ?? {}),
          feishu: { apiBaseUrl: remote.url },
        } as any;
      },
      { registerApp, configureApp: async () => {} },
    );
    await h.api.start();
    t.after(async () => {
      await h.close();
      await remote.close();
    });
    const start = await post<{
      sessionId: string;
      status: string;
      warning?: string;
      warningMessage?: string;
    }>(h.api.url, "/api/settings/adapters/feishu/setup", {});
    let session = start;
    for (let i = 0; i < 60; i++) {
      if (session.status === "ready" || session.status === "failed") break;
      await delay(25);
      session = await (
        await fetch(
          `${h.api.url}/api/settings/adapters/feishu/setup/status?sessionId=${start.sessionId}`,
        )
      ).json();
    }
    assert.equal(session.status, "ready");
    assert.equal(session.warning, "chat_listing");
    assert.match(String(session.warningMessage), /99991672/);
    assert.match(String(session.warningMessage), /Grant im:chat:readonly/);
    const done = await post<{
      status: string;
      warning?: string;
      warningMessage?: string;
    }>(h.api.url, "/api/settings/adapters/feishu/setup/complete", {
      sessionId: start.sessionId,
      chats: [],
      allowP2P: true,
    });
    assert.equal(done.status, "completed");
    assert.equal(done.warning, "chat_listing");
    assert.match(String(done.warningMessage), /99991672/);
    assert.equal(h.app.settings.adapters.feishu.enabled, true);
    assert.deepEqual(h.app.settings.adapters.feishu.chats, []);
  });

  it("aggregates details with redacted secrets and updates local rules", async (t) => {
    const configured: FeishuSetupAppConfig[] = [];
    const remote = await httpServer(async (req, res) => {
      res.setHeader("Content-Type", "application/json");
      if (req.url?.includes("tenant_access_token")) {
        res.end(
          JSON.stringify({
            code: 0,
            tenant_access_token: "temporary-token",
            expire: 7200,
          }),
        );
      } else if (req.url?.includes("/chats")) {
        res.end(
          JSON.stringify({
            code: 0,
            data: {
              items: [{ chat_id: "oc_release", name: "Release room" }],
              has_more: false,
            },
          }),
        );
      } else if (req.url?.includes("/bot/v3/info")) {
        res.end(
          JSON.stringify({
            code: 0,
            data: { bot: { app_name: "OpenSuperAgent", open_id: "ou_bot" } },
          }),
        );
      } else if (req.url?.includes("/application/v6/applications/")) {
        res.end(
          JSON.stringify({
            code: 0,
            data: { app: { app_name: "OpenSuperAgent App" } },
          }),
        );
      } else res.end(JSON.stringify({ code: 0 }));
    });
    const h = await temporaryApp(
      undefined,
      (c) => {
        c.connections = {
          ...(c.connections ?? {}),
          feishu: {
            enabled: true,
            receiveMode: "websocket",
            appId: APP_ID,
            appSecret: "super-secret-value",
            chats: ["oc_release"],
            actors: ["ou_user"],
            botOpenId: "ou_bot",
            apiBaseUrl: remote.url,
            allowP2P: true,
          },
        } as any;
      },
      {
        configureApp: async (input) => {
          configured.push(input);
        },
      },
    );
    await h.api.start();
    t.after(async () => {
      await h.close();
      await remote.close();
    });

    const details = await fetch(`${h.api.url}/api/settings/adapters/feishu/details`);
    assert.equal(details.status, 200);
    const body = await details.text();
    assert.ok(!body.includes("super-secret-value"));
    const parsed = JSON.parse(body);
    assert.equal(parsed.config.appSecretConfigured, true);
    assert.equal(parsed.appInfo.appName, "OpenSuperAgent App");
    assert.equal(parsed.appInfo.botName, "OpenSuperAgent");
    assert.deepEqual(parsed.chats, [
      { id: "oc_release", name: "Release room" },
    ]);

    const updated = await post<{ config: Record<string, unknown> }>(
      h.api.url,
      "/api/settings/adapters/feishu/update",
      {
        chats: ["oc_release", "oc_release"],
        actors: ["ou_second"],
        botOpenId: "ou_bot",
        allowP2P: false,
      },
    );
    assert.deepEqual(updated.config.chats, ["oc_release"]);
    assert.deepEqual(updated.config.actors, ["ou_second"]);
    assert.equal(updated.config.allowP2P, false);
    assert.equal(h.app.settings.adapters.feishu.appSecret, "super-secret-value");
    assert.equal(configured.length, 1);
    assert.equal(configured[0]?.domain, remote.url);
    const afterRules = await (
      await fetch(`${h.api.url}/api/settings/adapters/feishu/details`)
    ).json();
    assert.equal(afterRules.eventSubscription.state, "ok");
    assert.ok(afterRules.eventSubscription.checkedAt);

    const invalid = await fetch(
      `${h.api.url}/api/settings/adapters/feishu/update`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chats: [123], actors: [], botOpenId: "", allowP2P: true }),
      },
    );
    assert.equal(invalid.status, 400);
  });

  describe("event subscription diagnostics", () => {
    async function remoteStub() {
      return httpServer(async (req, res) => {
        res.setHeader("Content-Type", "application/json");
        if (req.url?.includes("tenant_access_token")) {
          res.end(
            JSON.stringify({
              code: 0,
              tenant_access_token: "temporary-token",
              expire: 7200,
            }),
          );
        } else if (req.url?.includes("/chats")) {
          res.end(
            JSON.stringify({ code: 0, data: { items: [], has_more: false } }),
          );
        } else res.end(JSON.stringify({ code: 0, data: {} }));
      });
    }

    it("checks on startup and supports forced manual repair", async (t) => {
      const remote = await remoteStub();
      const configured: FeishuSetupAppConfig[] = [];
      const h = await temporaryApp(
        undefined,
        (c) => {
          c.connections = {
            ...(c.connections ?? {}),
            feishu: {
              enabled: true,
              receiveMode: "websocket",
              appId: APP_ID,
              appSecret: "saved-secret",
              apiBaseUrl: `${remote.url}/open-apis`,
              chats: [],
              actors: [],
              allowP2P: true,
            },
          } as any;
        },
        {
          configureApp: async (input) => {
            configured.push(input);
          },
        },
      );
      await h.app.start();
      await h.api.start();
      t.after(async () => {
        await h.close();
        await remote.close();
      });
      await eventually(() => configured.length === 1);
      assert.deepEqual(configured[0], {
        appId: APP_ID,
        appSecret: "saved-secret",
        domain: remote.url,
      });
      const details = await (
        await fetch(`${h.api.url}/api/settings/adapters/feishu/details`)
      ).text();
      const parsed = JSON.parse(details);
      assert.equal(parsed.eventSubscription.state, "ok");
      assert.ok(parsed.eventSubscription.checkedAt);
      assert.ok(!details.includes("saved-secret"));

      const repaired = await post<{ state: string }>(
        h.api.url,
        "/api/settings/adapters/feishu/ensure-events",
        {},
      );
      assert.equal(repaired.state, "ok");
      assert.equal(configured.length, 2);
    });

    it("persists a redacted warning and retries on update and repair", async (t) => {
      const remote = await remoteStub();
      let fail = true;
      let calls = 0;
      const h = await temporaryApp(
        undefined,
        (c) => {
          c.connections = {
            ...(c.connections ?? {}),
            feishu: {
              enabled: true,
              receiveMode: "websocket",
              appId: APP_ID,
              appSecret: "saved-secret",
              apiBaseUrl: `${remote.url}/open-apis`,
              chats: [],
              actors: [],
              allowP2P: true,
            },
          } as any;
        },
        {
          configureApp: async () => {
            calls++;
            if (fail)
              throw { code: 99991672, message: "token=saved-secret is invalid" };
          },
        },
      );
      await h.app.start();
      await h.api.start();
      t.after(async () => {
        await h.close();
        await remote.close();
      });
      await eventually(() => calls === 1);
      const details = await (
        await fetch(`${h.api.url}/api/settings/adapters/feishu/details`)
      ).json();
      assert.equal(details.eventSubscription.state, "warning");
      assert.match(String(details.eventSubscription.message), /99991672/);
      assert.doesNotMatch(
        String(details.eventSubscription.message),
        /saved-secret/,
      );
      assert.ok(!JSON.stringify(details).includes("saved-secret"));

      await post(h.api.url, "/api/settings/adapters/feishu/update", {
        chats: [],
        actors: [],
        botOpenId: "",
        allowP2P: true,
      });
      assert.equal(calls, 2);

      fail = false;
      const repaired = await post<{ state: string; message?: string }>(
        h.api.url,
        "/api/settings/adapters/feishu/ensure-events",
        {},
      );
      assert.equal(repaired.state, "ok");
      assert.equal(repaired.message, undefined);
      assert.equal(calls, 3);
      const after = await (
        await fetch(`${h.api.url}/api/settings/adapters/feishu/details`)
      ).json();
      assert.equal(after.eventSubscription.state, "ok");
    });
  });
});
