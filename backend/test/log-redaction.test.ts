import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { EventBus } from "../src/events/bus.js";
import { createRedactor } from "../src/logging/redactor.js";
import { createSafeLogger } from "../src/logging/logger.js";
import { temporaryStore } from "./helpers/harness.js";

process.env.DEFAULT_AGENT_TYPE ??= "pizza";

describe("log redaction", () => {
  it("redacts known secrets, bearer tokens and sensitive fields in text", () => {
    const redactor = createRedactor({ secrets: ["super-secret-value"] });

    assert.equal(
      redactor.text("key=super-secret-value"),
      "key=[REDACTED]",
    );
    assert.equal(redactor.text("Bearer abc123secret"), "Bearer [REDACTED]");
    assert.equal(
      redactor.text('{"apiKey":"abc123secret","note":"ok"}'),
      '{"apiKey":"[REDACTED]","note":"ok"}',
    );
    assert.equal(
      redactor.text("postgresql://user:pass@host/db"),
      "postgresql://[REDACTED]@host/db",
    );
    assert.ok(redactor.text("a".repeat(2100)).endsWith("[truncated]"));
  });

  it("sanitizes nested objects, errors and circular references", () => {
    const redactor = createRedactor({ secrets: ["super-secret-value"] });
    const input: Record<string, unknown> = {
      token: "abc123secret",
      content: "private body",
      nested: { password: "hunter2safe", safe: "visible" },
    };
    input.self = input;

    const output = redactor.value(input) as Record<string, unknown>;
    assert.equal(output.token, "[REDACTED]");
    assert.equal(output.content, "[REDACTED]");
    assert.equal(output.self, "[Circular]");
    assert.equal((output.nested as Record<string, unknown>).password, "[REDACTED]");
    assert.equal((output.nested as Record<string, unknown>).safe, "visible");

    const errorText = redactor.error(new Error("Bearer abc123secret"));
    assert.match(errorText, /\[REDACTED\]/);
    assert.equal(errorText.includes("abc123secret"), false);
  });

  it("routes safe logger output through the redactor", () => {
    const redactor = createRedactor({ secrets: ["super-secret-value"] });
    const calls: string[] = [];
    const sink = {
      error: (...parts: string[]) => calls.push(parts.join(" ")),
      warn: () => undefined,
      info: () => undefined,
      debug: () => undefined,
      log: () => undefined,
    };
    const logger = createSafeLogger(redactor, sink);

    logger.error("Bearer abc123secret", new Error("token=abc123secret"));
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.includes("abc123secret"), false);
    assert.match(calls[0]!, /\[REDACTED\]/);
  });

  it("sanitizes event summaries and payloads before journaling", async () => {
    const h = await temporaryStore();
    const redactor = createRedactor({ secrets: ["event-secret-value"] });
    const events = new EventBus(h.store, redactor);
    try {
      const payload: Record<string, unknown> = {
        token: "event-token-123",
        nested: { content: "private body", safe: "visible" },
      };
      payload.self = payload;
      const event = events.emit({
        scope: "test",
        kind: "log",
        summary: "event-secret-value leaked",
        payload,
      });

      assert.equal(event.summary.includes("event-secret-value"), false);
      assert.match(event.summary, /\[REDACTED\]/);
      const sanitized = event.payload as Record<string, unknown>;
      assert.equal(sanitized.token, "[REDACTED]");
      assert.equal(sanitized.self, "[Circular]");
      assert.equal(
        (sanitized.nested as Record<string, unknown>).content,
        "[REDACTED]",
      );
      assert.equal((sanitized.nested as Record<string, unknown>).safe, "visible");

      let rows: Awaited<ReturnType<typeof h.store.journal.list>> = [];
      for (let attempt = 0; attempt < 20 && rows.length === 0; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        rows = await h.store.journal.list({ scope: "test" });
      }
      const persisted = JSON.stringify(rows);
      assert.equal(persisted.includes("event-secret-value"), false);
      assert.equal(persisted.includes("event-token-123"), false);
      assert.match(persisted, /\[REDACTED\]/);
    } finally {
      await h.close();
    }
  });
});
