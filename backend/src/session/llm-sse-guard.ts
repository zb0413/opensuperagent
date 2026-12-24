import { logger } from "../logging/index.js";

export interface LlmSseDiagnostic {
  reason: "malformed_sse_retry" | "malformed_sse_exhausted";
  scope: string;
  /** 1-based number of the failed attempt. */
  attempt: number;
  frames: number;
  bytes: number;
  /** Machine-readable failure cause; never contains raw SSE payload. */
  detail: string;
}

export interface LlmSseGuardOptions {
  /** Extra attempts after the initial model request (default 2, i.e. 3 total). */
  maxRetries?: number;
  /** Upper bound of a single SSE `data` payload in characters. */
  maxFrameChars?: number;
  /** Upper bound of a single model response body in bytes. */
  maxBodyBytes?: number;
  /** Short backoff before each replay, in milliseconds. */
  backoffMs?: number[];
  /** Optional diagnostic sink (e.g. EventBus warning events). */
  onDiagnostic?: (input: LlmSseDiagnostic) => void;
}

const DEFAULT_OPTIONS: Required<Omit<LlmSseGuardOptions, "onDiagnostic">> = {
  maxRetries: 2,
  maxFrameChars: 512 * 1024,
  maxBodyBytes: 64 * 1024 * 1024,
  backoffMs: [150, 400],
};

type FetchLike = typeof globalThis.fetch;
type FetchInput = Parameters<FetchLike>[0];
type FetchInit = Parameters<FetchLike>[1];
type FetchBody = NonNullable<FetchInit>["body"];

interface ProviderRegistration {
  baseUrl: string;
  scope: string;
}

interface SseFrame {
  event?: string;
  data: string;
}

interface NormalizedFrame {
  text: string;
  terminal: boolean;
}

interface AttemptResult {
  /** Validated canonical frames, emitted only for a successful attempt. */
  frames: string[];
  /** Canonicalized frames including malformed ones, used when retries exhaust. */
  rawFrames: string[];
  /** Original body chunks, used as the last-resort passthrough. */
  rawChunks: Uint8Array[];
  anomaly: SseAnomaly | null;
  raw: Uint8Array | null;
  framesParsed: number;
  bytesRead: number;
}

class SseAnomaly extends Error {
  constructor(readonly detail: string) {
    super(detail);
  }
}

interface GuardState {
  options: Required<Omit<LlmSseGuardOptions, "onDiagnostic">>;
  diagnostic?: (input: LlmSseDiagnostic) => void;
}

const providers = new Map<string, ProviderRegistration>();
let state: GuardState | null = null;
let originalFetch: FetchLike | null = null;

function normalizeBaseUrl(value: string): string {
  return value.trim().replace(/\/+$/, "");
}

function urlOf(input: FetchInput): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function findProvider(url: string): ProviderRegistration | null {
  const path = url.split(/[?#]/, 1)[0] ?? url;
  let best: ProviderRegistration | null = null;
  for (const registration of providers.values()) {
    const base = registration.baseUrl;
    if (
      (path === base || path.startsWith(`${base}/`)) &&
      (!best || base.length > best.baseUrl.length)
    ) {
      best = registration;
    }
  }
  return best;
}

function headerValue(
  input: FetchInput,
  init: FetchInit,
  name: string,
): string {
  const fromInit = init?.headers ? new Headers(init.headers).get(name) : null;
  if (fromInit) return fromInit;
  if (typeof input !== "string" && !(input instanceof URL))
    return input.headers.get(name) ?? "";
  return "";
}

function methodOf(input: FetchInput, init: FetchInit): string {
  const method =
    init?.method ??
    (typeof input !== "string" && !(input instanceof URL) ? input.method : "GET");
  return method.toUpperCase();
}

function bodyTextOf(init: FetchInit): string {
  return typeof init?.body === "string" ? init.body : "";
}

function isReplayableBody(body: FetchBody | null | undefined): boolean {
  if (body == null || typeof body === "string") return true;
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return true;
  if (typeof Blob !== "undefined" && body instanceof Blob) return true;
  if (body instanceof URLSearchParams) return true;
  return false;
}

/**
 * Match streaming LLM requests only: registered provider baseUrl, POST with
 * JSON body, and either `stream: true` or `Accept: text/event-stream`.
 * Both Anthropic and OpenAI SDKs send `Accept: application/json` for streams.
 */
function isStreamingModelRequest(
  input: FetchInput,
  init: FetchInit,
): ProviderRegistration | null {
  const registration = findProvider(urlOf(input));
  if (!registration) return null;
  if (methodOf(input, init) !== "POST") return null;
  if (!headerValue(input, init, "content-type").toLowerCase().includes("application/json"))
    return null;
  const accept = headerValue(input, init, "accept");
  const streamFlag = /"stream"\s*:\s*true/.test(bodyTextOf(init));
  return accept.includes("text/event-stream") || streamFlag
    ? registration
    : null;
}

function isSseResponse(response: Response): boolean {
  return (
    response.ok &&
    (response.headers.get("content-type") ?? "")
      .toLowerCase()
      .includes("text/event-stream") &&
    !!response.body
  );
}

function isAborted(signal?: AbortSignal | null): boolean {
  return !!signal?.aborted;
}

function delay(ms: number, signal?: AbortSignal | null): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Incremental SSE frame parser. Only complete frames (blank-line delimited)
 * are validated, so long responses are checked chunk by chunk without
 * buffering the whole body.
 */
class SseFrameParser {
  private buffer = "";
  private dataLines: string[] = [];
  private eventName = "";
  private frameChars = 0;
  private readonly decoder = new TextDecoder();
  frames = 0;
  bytes = 0;
  sawTerminal = false;

  constructor(
    private readonly maxFrameChars: number,
    private readonly maxBodyBytes: number,
  ) {}

  push(chunk: Uint8Array): SseFrame[] {
    this.bytes += chunk.byteLength;
    if (this.bytes > this.maxBodyBytes) throw new SseAnomaly("body_too_large");
    this.buffer += this.decoder.decode(chunk, { stream: true });
    const lines = this.buffer.split("\n");
    this.buffer = lines.pop() ?? "";
    const frames: SseFrame[] = [];
    for (const rawLine of lines) {
      const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
      const frame = this.consumeLine(line);
      if (frame) frames.push(frame);
    }
    return frames;
  }

  finish(): SseFrame[] {
    this.buffer += this.decoder.decode();
    const frames: SseFrame[] = [];
    if (this.buffer) {
      const line = this.buffer.endsWith("\r")
        ? this.buffer.slice(0, -1)
        : this.buffer;
      this.buffer = "";
      const frame = this.consumeLine(line);
      if (frame) frames.push(frame);
    }
    const tail = this.flush();
    if (tail) frames.push(tail);
    return frames;
  }

  private consumeLine(line: string): SseFrame | null {
    if (line === "") return this.flush();
    if (line.startsWith(":")) return null;
    if (line.startsWith("data:")) {
      const data = line.slice(5).replace(/^ /, "");
      this.frameChars += data.length;
      if (this.frameChars > this.maxFrameChars)
        throw new SseAnomaly("frame_too_large");
      this.dataLines.push(data);
      return null;
    }
    if (line.startsWith("event:")) {
      this.eventName = line.slice(6).replace(/^ /, "").trim();
      return null;
    }
    return null;
  }

  private flush(): SseFrame | null {
    const frame =
      this.dataLines.length > 0
        ? {
            ...(this.eventName ? { event: this.eventName } : {}),
            data: this.dataLines.join("\n").trim(),
          }
        : null;
    this.dataLines = [];
    this.eventName = "";
    this.frameChars = 0;
    if (frame?.data) this.frames += 1;
    return frame?.data ? frame : null;
  }
}

/** Re-serialize a validated frame as canonical SSE; throws on malformed JSON. */
function normalizeFrame(frame: SseFrame): NormalizedFrame | null {
  const data = frame.data.trim();
  if (!data) return null;
  if (data === "[DONE]") {
    return { text: "data: [DONE]\n\n", terminal: true };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    throw new SseAnomaly("malformed_json");
  }
  const text = `${frame.event ? `event: ${frame.event}\n` : ""}data: ${JSON.stringify(parsed)}\n\n`;
  const record =
    parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  const terminal =
    frame.event === "message_stop" ||
    frame.event === "error" ||
    record?.type === "message_stop" ||
    record?.type === "error";
  return { text, terminal };
}

function emitDiagnostic(
  registration: ProviderRegistration,
  reason: LlmSseDiagnostic["reason"],
  attempt: number,
  detail: string,
  frames: number,
  bytes: number,
): void {
  const payload: LlmSseDiagnostic = {
    reason,
    scope: registration.scope,
    attempt,
    frames,
    bytes,
    detail,
  };
  logger.warn(
    `[llm-sse-guard] ${reason} (scope=${registration.scope}, attempt=${attempt}, detail=${detail}, frames=${frames}, bytes=${bytes})`,
  );
  try {
    state?.diagnostic?.(payload);
  } catch (err) {
    logger.error("[llm-sse-guard] diagnostic hook failed", err);
  }
}

/**
 * Install an idempotent process-wide `globalThis.fetch` wrapper that guards
 * streaming model requests. Returns a disposer. Must be installed before the
 * Pizza/Pi SDK modules are imported (Pizza captures `globalThis.fetch` at
 * import time).
 */
export function installLlmSseGuard(options: LlmSseGuardOptions = {}): () => void {
  if (process.env.OPENSUPERAGENT_LLM_SSE_GUARD === "0") return () => undefined;
  if (state) {
    if (options.onDiagnostic) state.diagnostic = options.onDiagnostic;
    return () => uninstallLlmSseGuard();
  }
  const resolved: GuardState["options"] = {
    maxRetries: options.maxRetries ?? DEFAULT_OPTIONS.maxRetries,
    maxFrameChars: options.maxFrameChars ?? DEFAULT_OPTIONS.maxFrameChars,
    maxBodyBytes: options.maxBodyBytes ?? DEFAULT_OPTIONS.maxBodyBytes,
    backoffMs: options.backoffMs ?? DEFAULT_OPTIONS.backoffMs,
  };
  const original = globalThis.fetch;
  const wrapped: FetchLike = async (input, init) => {
    const registration = isStreamingModelRequest(input, init);
    if (!registration || !original) return original(input, init);
    const signal =
      init?.signal ??
      (typeof input !== "string" && !(input instanceof URL) ? input.signal : null);
    const maxRetries = isReplayableBody(init?.body) ? resolved.maxRetries : 0;
    const encoder = new TextEncoder();

    const runAttempt = async (): Promise<AttemptResult> => {
      const parser = new SseFrameParser(
        resolved.maxFrameChars,
        resolved.maxBodyBytes,
      );
      const frames: string[] = [];
      const rawFrames: string[] = [];
      const rawChunks: Uint8Array[] = [];
      let anomaly: SseAnomaly | null = null;
      const response = await original(input, init);
      if (!isSseResponse(response)) {
        const buffer = await response.arrayBuffer();
        return {
          frames,
          rawFrames,
          rawChunks,
          anomaly: null,
          raw: new Uint8Array(buffer),
          framesParsed: 0,
          bytesRead: buffer.byteLength,
        };
      }
      const reader = response.body!.getReader();
      const collect = (list: SseFrame[]) => {
        for (const frame of list) {
          rawFrames.push(
            `${frame.event ? `event: ${frame.event}\n` : ""}data: ${frame.data}\n\n`,
          );
          const normalized = normalizeFrame(frame);
          if (normalized) {
            frames.push(normalized.text);
            if (normalized.terminal) parser.sawTerminal = true;
          }
        }
      };
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          rawChunks.push(value);
          collect(parser.push(value));
        }
        collect(parser.finish());
        if (parser.frames === 0) anomaly = new SseAnomaly("empty_stream");
        else if (!parser.sawTerminal) anomaly = new SseAnomaly("premature_end");
      } catch (error) {
        if (isAborted(signal)) throw error;
        anomaly =
          error instanceof SseAnomaly ? error : new SseAnomaly("stream_read_error");
      } finally {
        await reader.cancel().catch(() => undefined);
      }
      return {
        frames,
        rawFrames,
        rawChunks,
        anomaly,
        raw: null,
        framesParsed: parser.frames,
        bytesRead: parser.bytes,
      };
    };

    const guarded = new ReadableStream<Uint8Array>({
      async pull(controller) {
        let attempt = 0;
        for (;;) {
          const result = await runAttempt();
          let exhausted = false;
          if (result.anomaly) {
            if (isAborted(signal) || attempt >= maxRetries) {
              exhausted = true;
              emitDiagnostic(
                registration,
                "malformed_sse_exhausted",
                attempt + 1,
                result.anomaly.detail,
                result.framesParsed,
                result.bytesRead,
              );
            } else {
              emitDiagnostic(
                registration,
                "malformed_sse_retry",
                attempt + 1,
                result.anomaly.detail,
                result.framesParsed,
                result.bytesRead,
              );
              await delay(resolved.backoffMs[attempt] ?? 0, signal);
              attempt += 1;
              continue;
            }
          }
          if (result.raw) controller.enqueue(result.raw);
          else {
            // Exhausted retries fall back to the last stream as received so the
            // SDK's existing failure/repair path is preserved.
            if (exhausted) {
              if (result.rawChunks.length > 0) {
                for (const chunk of result.rawChunks) controller.enqueue(chunk);
              } else {
                for (const frame of result.rawFrames)
                  controller.enqueue(encoder.encode(frame));
              }
            } else {
              for (const frame of result.frames)
                controller.enqueue(encoder.encode(frame));
            }
          }
          controller.close();
          return;
        }
      },
    });

    return new Response(guarded, {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    });
  };
  globalThis.fetch = wrapped;
  originalFetch = original;
  state = { options: resolved, diagnostic: options.onDiagnostic };
  return () => uninstallLlmSseGuard();
}

export function setLlmSseGuardDiagnostic(
  handler?: (input: LlmSseDiagnostic) => void,
): void {
  if (state) state.diagnostic = handler;
}

export function registerLlmProviderBaseUrl(baseUrl: string, scope = "system"): void {
  const normalized = normalizeBaseUrl(baseUrl);
  if (!normalized) return;
  providers.set(normalized, { baseUrl: normalized, scope });
}

export function clearLlmProviderBaseUrls(): void {
  providers.clear();
}

export function uninstallLlmSseGuard(): void {
  if (originalFetch) {
    globalThis.fetch = originalFetch;
    originalFetch = null;
  }
  state = null;
  providers.clear();
}

// Install eagerly at module load so SDK modules that capture `globalThis.fetch`
// while they are first evaluated (e.g. Pizza's diagnostics fetch wrapper) route
// streaming model requests through the guard. Re-installing later is idempotent
// and only attaches diagnostic hooks.
installLlmSseGuard();
