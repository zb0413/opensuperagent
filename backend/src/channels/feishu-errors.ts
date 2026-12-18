/** Utilities for turning Feishu/Lark SDK, HTTP and business errors into readable text. */

const MAX_DETAIL_LENGTH = 900;
const GENERIC_MESSAGES = /^Request failed with status code \d+$/i;
const SKIP_KEYS = new Set([
  "config",
  "request",
  "stack",
  "headers",
  "responseHeaders",
  "ca",
  "cert",
]);

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object";
}

/** Strip control characters and collapse whitespace without touching URLs. */
function clean(value: unknown): string {
  if (typeof value === "number" || typeof value === "bigint")
    return String(value);
  if (typeof value !== "string") return "";
  return value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Breadth-first field collection; request/response noise is never traversed. */
function collect(root: unknown, keys: readonly string[]): unknown[] {
  const found: unknown[] = [];
  const queue: { value: unknown; depth: number }[] = [
    { value: root, depth: 0 },
  ];
  const seen = new WeakSet<object>();
  while (queue.length) {
    const { value, depth } = queue.shift()!;
    if (!isObject(value) || depth > 5 || seen.has(value)) continue;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const item of value) queue.push({ value: item, depth: depth + 1 });
      continue;
    }
    for (const key of keys) {
      const candidate = value[key];
      if (candidate !== undefined && candidate !== null && candidate !== "")
        found.push(candidate);
    }
    for (const [key, item] of Object.entries(value)) {
      if (SKIP_KEYS.has(key) || !isObject(item)) continue;
      queue.push({ value: item, depth: depth + 1 });
    }
  }
  return found;
}

function firstText(
  root: unknown,
  keys: readonly string[],
  exclude?: RegExp,
): string {
  for (const candidate of collect(root, keys)) {
    const text = clean(candidate);
    if (text && !exclude?.test(text)) return text;
  }
  return "";
}

function limit(text: string): string {
  return text.length <= MAX_DETAIL_LENGTH
    ? text
    : `${text.slice(0, MAX_DETAIL_LENGTH)}…`;
}

/**
 * Build a sanitized, bounded description of a Feishu error.
 * Tokens, secrets, request config and stack traces are deliberately skipped.
 */
export function describeFeishuError(
  error: unknown,
  redact: (text: string) => string,
): string {
  const code = firstText(error, ["code"]);
  const detail =
    firstText(error, ["msg", "errmsg", "error_msg", "error_description"]) ||
    firstText(error, ["message"], GENERIC_MESSAGES);
  const parts: string[] = [];
  if (code) parts.push(`code ${code}`);
  if (detail) parts.push(detail);
  return limit(redact(parts.join(": ") || "Feishu request failed"));
}

/**
 * Format a Feishu business response (data.code / data.msg) as a warning.
 * Used by credential checks where a non-zero code is not a hard failure.
 */
export function formatFeishuApiWarning(
  code: number | string,
  message: unknown,
  redact: (text: string) => string,
): string {
  const detail = clean(message);
  const raw = detail
    ? `Chat listing failed (code ${code}): ${detail}`
    : `Chat listing failed (code ${code})`;
  return limit(redact(raw));
}
