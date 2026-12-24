import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { ServerResponse } from "node:http";
import {
  installLlmSseGuard,
  registerLlmProviderBaseUrl,
  uninstallLlmSseGuard,
  type LlmSseDiagnostic,
} from "../src/session/llm-sse-guard.js";
import { httpServer, jsonBody } from "./helpers/harness.js";

function sseResponse(res: ServerResponse, body: string) {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.end(body);
}

function streamRequest(url: string, signal?: AbortSignal) {
  return fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ stream: true, model: "fixture" }),
    signal,
  });
}

describe("LLM SSE guard", () => {
  it("normalizes CRLF, multiline data, comments and heartbeats into canonical frames", async () => {
    const diagnostics: LlmSseDiagnostic[] = [];
    let calls = 0;
    const remote = await httpServer(async (req, res) => {
      await jsonBody(req);
      calls++;
      sseResponse(
        res,
        [
          ": keepalive\n\n",
          "event: message_start\r\n",
          'data: {"type":"message_start","message":{"id":"m1"}}\r\n',
          "\r\n",
          "event: content_block_delta\n",
          'data: {"type":"content_block_delta",\n',
          'data: "delta":{"type":"text_delta","text":"hello"}}\n',
          "\n",
          "event: message_stop\n",
          'data: {"type":"message_stop"}\n',
          "\n",
        ].join(""),
      );
    });
    uninstallLlmSseGuard();
    installLlmSseGuard({ onDiagnostic: (d) => diagnostics.push(d) });
    registerLlmProviderBaseUrl(remote.url, "task-guard-normalize");
    try {
      const response = await streamRequest(`${remote.url}/v1/messages?beta=true`);
      const text = await response.text();
      assert.equal(calls, 1);
      assert.deepEqual(diagnostics, []);
      assert.match(text, /event: message_start\ndata: \{"type":"message_start","message":\{"id":"m1"\}\}\n\n/);
      assert.match(text, /data: \{"type":"content_block_delta","delta":\{"type":"text_delta","text":"hello"\}\}\n\n/);
      assert.match(text, /event: message_stop\ndata: \{"type":"message_stop"\}\n\n/);
      assert.doesNotMatch(text, /keepalive/);
    } finally {
      uninstallLlmSseGuard();
      await remote.close();
    }
  });

  it("replays one malformed frame idempotently and records redacted diagnostics", async () => {
    const diagnostics: LlmSseDiagnostic[] = [];
    const bodies: unknown[] = [];
    let calls = 0;
    const remote = await httpServer(async (req, res) => {
      const body = await jsonBody(req);
      bodies.push(body);
      calls++;
      if (calls === 1) {
        sseResponse(
          res,
          'data: {"choices":[{"delta":{"content":"partial"}}]}\n\n' +
            'data: {broken json: "SECRET_SSE_TOKEN"}\n\n' +
            "data: [DONE]\n\n",
        );
      } else {
        sseResponse(
          res,
          'data: {"choices":[{"delta":{"content":"clean"}}]}\n\n' +
            "data: [DONE]\n\n",
        );
      }
    });
    uninstallLlmSseGuard();
    installLlmSseGuard({ backoffMs: [0, 0], onDiagnostic: (d) => diagnostics.push(d) });
    registerLlmProviderBaseUrl(remote.url, "task-guard-retry");
    try {
      const response = await streamRequest(`${remote.url}/chat/completions`);
      const text = await response.text();
      assert.equal(calls, 2);
      assert.deepEqual(bodies[0], bodies[1]);
      assert.match(text, /"content":"clean"/);
      assert.doesNotMatch(text, /partial|SECRET_SSE_TOKEN/);
      assert.equal(diagnostics.length, 1);
      assert.equal(diagnostics[0]?.reason, "malformed_sse_retry");
      assert.equal(diagnostics[0]?.scope, "task-guard-retry");
      assert.equal(diagnostics[0]?.attempt, 1);
      assert.equal(diagnostics[0]?.detail, "malformed_json");
      assert.ok(!JSON.stringify(diagnostics).includes("SECRET_SSE_TOKEN"));
    } finally {
      uninstallLlmSseGuard();
      await remote.close();
    }
  });

  it("stops retrying at maxRetries and passes the last response through", async () => {
    const diagnostics: LlmSseDiagnostic[] = [];
    let calls = 0;
    const remote = await httpServer(async (req, res) => {
      await jsonBody(req);
      calls++;
      sseResponse(res, 'data: {"type":"message_start"}\n\ndata: NOT_JSON\n\n');
    });
    uninstallLlmSseGuard();
    installLlmSseGuard({
      maxRetries: 1,
      backoffMs: [0],
      onDiagnostic: (d) => diagnostics.push(d),
    });
    registerLlmProviderBaseUrl(remote.url, "task-guard-exhausted");
    try {
      const response = await streamRequest(`${remote.url}/v1/messages`);
      const text = await response.text();
      assert.equal(calls, 2);
      assert.equal(diagnostics.length, 2);
      assert.equal(diagnostics[0]?.reason, "malformed_sse_retry");
      assert.equal(diagnostics[1]?.reason, "malformed_sse_exhausted");
      assert.match(text, /NOT_JSON/);
    } finally {
      uninstallLlmSseGuard();
      await remote.close();
    }
  });

  it("retries streams that end before a terminal event", async () => {
    const diagnostics: LlmSseDiagnostic[] = [];
    let calls = 0;
    const remote = await httpServer(async (req, res) => {
      await jsonBody(req);
      calls++;
      sseResponse(
        res,
        calls === 1
          ? 'data: {"choices":[{"delta":{"content":"cut"}}]}\n\n'
          : 'data: {"choices":[{"delta":{"content":"done"}}]}\n\ndata: [DONE]\n\n',
      );
    });
    uninstallLlmSseGuard();
    installLlmSseGuard({ backoffMs: [0, 0], onDiagnostic: (d) => diagnostics.push(d) });
    registerLlmProviderBaseUrl(remote.url, "task-guard-terminal");
    try {
      const text = await (await streamRequest(`${remote.url}/chat/completions`)).text();
      assert.equal(calls, 2);
      assert.equal(diagnostics[0]?.detail, "premature_end");
      assert.match(text, /"content":"done"/);
      assert.doesNotMatch(text, /"content":"cut"/);
    } finally {
      uninstallLlmSseGuard();
      await remote.close();
    }
  });

  it("does not intercept non-stream requests or unregistered base URLs", async () => {
    let calls = 0;
    const remote = await httpServer(async (req, res) => {
      await jsonBody(req);
      calls++;
      sseResponse(res, "data: NOT_JSON\n\ndata: [DONE]\n\n");
    });
    uninstallLlmSseGuard();
    installLlmSseGuard({ backoffMs: [0, 0] });
    registerLlmProviderBaseUrl("http://127.0.0.1:1", "task-guard-other");
    try {
      const unregistered = await streamRequest(`${remote.url}/chat/completions`);
      assert.equal(await unregistered.text(), "data: NOT_JSON\n\ndata: [DONE]\n\n");
      assert.equal(calls, 1);

      registerLlmProviderBaseUrl(remote.url, "task-guard-nonstream");
      const plain = await fetch(`${remote.url}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ stream: false }),
      });
      assert.equal(await plain.text(), "data: NOT_JSON\n\ndata: [DONE]\n\n");
      assert.equal(calls, 2);
    } finally {
      uninstallLlmSseGuard();
      await remote.close();
    }
  });

  it("respects abort signals and checks per-frame size limits", async () => {
    const diagnostics: LlmSseDiagnostic[] = [];
    const remote = await httpServer(async (req, res) => {
      await jsonBody(req);
      sseResponse(res, `data: {"pad":"${"x".repeat(60)}"}\n\ndata: [DONE]\n\n`);
    });
    uninstallLlmSseGuard();
    installLlmSseGuard({
      maxFrameChars: 20,
      backoffMs: [0, 0],
      onDiagnostic: (d) => diagnostics.push(d),
    });
    registerLlmProviderBaseUrl(remote.url, "task-guard-frame-limit");
    try {
      const text = await (await streamRequest(`${remote.url}/v1/messages`)).text();
      assert.equal(diagnostics[0]?.detail, "frame_too_large");
      assert.equal(diagnostics.at(-1)?.reason, "malformed_sse_exhausted");
      assert.match(text, /"pad":/);

      const controller = new AbortController();
      controller.abort();
      await assert.rejects(async () => {
        const aborted = await streamRequest(`${remote.url}/v1/messages`, controller.signal);
        await aborted.text();
      });
    } finally {
      uninstallLlmSseGuard();
      await remote.close();
    }
  });
});
