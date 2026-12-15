const REDACTED = "[REDACTED]";
const MAX_LENGTH = 2000;
const SENSITIVE_KEY_PATTERN =
  /(api[-_]?key|token|secret|password|passwd|authorization|credential|admin[-_]?token|encrypt[-_]?key|verification[-_]?token|outbound[-_]?secret)/i;
const CONTENT_KEY_PATTERN = /^(content|body|raw|stdout|stderr|stack)$/i;

function redactText(value: string): string {
  let result = value;
  result = result.replace(/(:\/\/)([^/@\s]+):([^/@\s]+)@/g, `$1${REDACTED}@`);
  result = result.replace(
    /\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi,
    `Bearer ${REDACTED}`,
  );
  result = result.replace(
    /(["']?\b(?:api[-_]?key|token|secret|password|passwd|authorization|credential|admin[-_]?token|encrypt[-_]?key|verification[-_]?token|outbound[-_]?secret)\b["']?\s*[:=]\s*)(["'])(.*?)\2/gi,
    (match, prefix: string, quote: string, secret: string) =>
      secret.startsWith(REDACTED) ? match : `${prefix}${quote}${REDACTED}${quote}`,
  );
  result = result.replace(
    /\b(api[-_]?key|token|secret|password|passwd|authorization|credential|admin[-_]?token|encrypt[-_]?key|verification[-_]?token|outbound[-_]?secret)\b\s*[:=]\s*([^\s"',;&}]+)/gi,
    (match, key: string, secret: string) =>
      secret.startsWith(REDACTED) ? match : `${key}=${REDACTED}`,
  );
  return result.length <= MAX_LENGTH ? result : `${result.slice(0, MAX_LENGTH)}[truncated]`;
}

function sanitizeValue(
  input: unknown,
  depth = 0,
  seen: WeakSet<object> = new WeakSet<object>(),
): unknown {
  if (typeof input === "string") return redactText(input);
  if (input === null || typeof input !== "object") return input;
  if (depth >= 8) return "[Truncated]";
  if (seen.has(input)) return "[Circular]";
  seen.add(input);
  try {
    if (Array.isArray(input))
      return input.slice(0, 50).map((item) => sanitizeValue(item, depth + 1, seen));
    if (input instanceof Date) return input.toISOString();
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(input)) {
      if (SENSITIVE_KEY_PATTERN.test(key) || CONTENT_KEY_PATTERN.test(key)) {
        result[key] = REDACTED;
      } else {
        result[key] = sanitizeValue(item, depth + 1, seen);
      }
    }
    return result;
  } finally {
    seen.delete(input);
  }
}

/** Format an error for console output without leaking secrets or user content. */
export function safeErrorText(error: unknown): string {
  if (error instanceof Error) {
    const parts = [error.name || "Error", redactText(error.message || String(error))];
    const status = (error as { status?: unknown }).status;
    if (typeof status === "number" || typeof status === "string")
      parts.push(`status=${redactText(String(status))}`);
    return parts.join(": ");
  }
  if (typeof error === "string") return redactText(error);
  const sanitized = sanitizeValue(error);
  if (typeof sanitized === "object") {
    try {
      return redactText(JSON.stringify(sanitized));
    } catch {
      return redactText(String(sanitized));
    }
  }
  return redactText(String(sanitized));
}

/** Drop-in replacement for `console.error(error)` call sites. */
export function safeLogError(error: unknown): void {
  console.error(safeErrorText(error));
}
