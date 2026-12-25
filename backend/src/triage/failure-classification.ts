/** Transient failures that are safe to retry by re-dispatching a fresh worker task. */
export type TransientFailureKind = "malformed_sse";

const MALFORMED_SSE_ERROR =
  /malformed server-sent event JSON|malformed_sse_exhausted/i;

/**
 * Classify a worker failure reason without inspecting raw SSE payloads.
 * Only transport-level, non-deterministic errors belong here; business
 * failures, budget limits and length truncations must stay on the human path.
 */
export function classifyTransientFailure(
  reason: string,
): TransientFailureKind | null {
  return MALFORMED_SSE_ERROR.test(reason) ? "malformed_sse" : null;
}
