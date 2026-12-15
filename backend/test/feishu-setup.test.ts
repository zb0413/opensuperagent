import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { temporaryApp, httpServer, jsonBody } from "./helpers/harness.js";
import type {
  FeishuSetupAppConfig,
  RegisterAppFn,
} from "../src/channels/feishu-setup.js";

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
});
