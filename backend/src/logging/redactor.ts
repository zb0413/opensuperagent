export const REDACTED = "[REDACTED]";

export interface Redactor {
  text(value: string): string;
  value(input: unknown): unknown;
  error(input: unknown): string;
}

export interface RedactorOptions {
  /** When false, redaction is a no-op. Intended only for local debugging. */
  enabled?: boolean;
  /** Known literal secrets, or a callback reflecting live settings. */
  secrets?: string[] | (() => string[]);
  /** Maximum length of any single string written to a log or event. */
  maxStringLength?: number;
}

const SENSITIVE_KEY_PATTERN =
  /(api[-_]?key|token|secret|password|passwd|authorization|credential|admin[-_]?token|encrypt[-_]?key|verification[-_]?token|outbound[-_]?secret)/i;
const CONTENT_KEY_PATTERN = /^(content|body|raw|stdout|stderr|stack)$/i;
const DEFAULT_MAX_STRING_LENGTH = 2000;
const MAX_DEPTH = 8;
const MAX_ITEMS = 50;

function truncate(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}[truncated]`;
}

function appliedSecrets(options: RedactorOptions): string[] {
  const source = options.secrets;
  const values = typeof source === "function" ? source() : (source ?? []);
  return values
    .filter((value): value is string => typeof value === "string" && value.length >= 4)
    .sort((a, b) => b.length - a.length);
}

function applyPatternRules(text: string): string {
  let result = text;

  // credentials embedded in URLs, e.g. postgresql://user:pass@host/db
  result = result.replace(/(:\/\/)([^/@\s]+):([^/@\s]+)@/g, `$1${REDACTED}@`);

  // Bearer tokens, including ones not preceded by an Authorization header.
  result = result.replace(
    /\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi,
    `Bearer ${REDACTED}`,
  );

  // Quoted key/value pairs, as found in JSON or serialized request bodies.
  result = result.replace(
    /(["']?\b(?:api[-_]?key|token|secret|password|passwd|authorization|credential|admin[-_]?token|encrypt[-_]?key|verification[-_]?token|outbound[-_]?secret)\b["']?\s*[:=]\s*)(["'])(.*?)\2/gi,
    (match, prefix: string, quote: string, value: string) =>
      value.startsWith(REDACTED) ? match : `${prefix}${quote}${REDACTED}${quote}`,
  );

  // Unquoted key/value pairs, including query strings and header dumps.
  result = result.replace(
    /\b(api[-_]?key|token|secret|password|passwd|authorization|credential|admin[-_]?token|encrypt[-_]?key|verification[-_]?token|outbound[-_]?secret)\b\s*[:=]\s*([^\s"',;&}]+)/gi,
    (match, key: string, value: string) =>
      value.startsWith(REDACTED) ? match : `${key}=${REDACTED}`,
  );

  return result;
}

export function createRedactor(options: RedactorOptions = {}): Redactor {
  const enabled = options.enabled !== false;
  const maxStringLength = options.maxStringLength ?? DEFAULT_MAX_STRING_LENGTH;

  const text = (value: string): string => {
    if (!enabled || !value) return value;
    let result = value;
    for (const secret of appliedSecrets(options))
      result = result.split(secret).join(REDACTED);
    result = applyPatternRules(result);
    return truncate(result, maxStringLength);
  };

  const error = (input: unknown): string => {
    if (!enabled) return input instanceof Error ? String(input) : String(input);
    if (input instanceof Error) {
      const parts = [input.name || "Error"];
      const message = text(input.message || String(input));
      if (message) parts.push(message);
      const code = (input as { code?: unknown }).code;
      const status = (input as { status?: unknown }).status;
      if (typeof code === "string" || typeof code === "number")
        parts.push(`code=${text(String(code))}`);
      if (typeof status === "string" || typeof status === "number")
        parts.push(`status=${text(String(status))}`);
      return parts.join(": ");
    }
    return text(String(input));
  };

  const value = (
    input: unknown,
    depth = 0,
    seen: WeakSet<object> = new WeakSet<object>(),
  ): unknown => {
    if (!enabled) return input;
    if (typeof input === "string") return text(input);
    if (typeof input === "bigint") return text(input.toString());
    if (typeof input === "function") return "[Function]";
    if (typeof input === "symbol") return input.toString();
    if (input === null || typeof input !== "object") return input;

    if (input instanceof Error) return error(input);
    if (depth >= MAX_DEPTH) return "[Truncated]";
    if (seen.has(input)) return "[Circular]";

    seen.add(input);
    try {
      if (Array.isArray(input))
        return input
          .slice(0, MAX_ITEMS)
          .map((item) => value(item, depth + 1, seen));

      if (input instanceof Date) return input.toISOString();

      if (input instanceof Map) {
        const result: Record<string, unknown> = {};
        let index = 0;
        for (const [key, item] of input) {
          if (index++ >= MAX_ITEMS) break;
          result[text(String(key))] = sanitizeEntry(String(key), item, depth, seen);
        }
        return result;
      }

      if (input instanceof Set)
        return [...input].slice(0, MAX_ITEMS).map((item) => value(item, depth + 1, seen));

      const result: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(input))
        result[text(key)] = sanitizeEntry(key, item, depth, seen);
      return result;
    } finally {
      seen.delete(input);
    }
  };

  const sanitizeEntry = (
    key: string,
    item: unknown,
    depth: number,
    seen: WeakSet<object>,
  ): unknown => {
    if (SENSITIVE_KEY_PATTERN.test(key) || CONTENT_KEY_PATTERN.test(key))
      return REDACTED;
    return value(item, depth + 1, seen);
  };

  return { text, value, error };
}
