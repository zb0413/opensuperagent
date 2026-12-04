import { readFileSync } from "node:fs";
import type { DataPaths } from "../paths.js";
import type { Trigger } from "../types.js";

/** Read the structured payload blob behind a trigger; returns null when missing/invalid. */
export function readTriggerPayload(paths: DataPaths, trigger: Trigger): Record<string, unknown> | null {
  if (!/^blob_[a-zA-Z0-9]+\.json$/.test(trigger.payloadRef)) return null;
  try {
    const payload: unknown = JSON.parse(
      readFileSync(paths.blob(trigger.payloadRef), "utf8"),
    );
    return payload && typeof payload === "object" && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function triggerText(paths: DataPaths, trigger: Trigger): string {
  const payload = readTriggerPayload(paths, trigger);
  return typeof payload?.text === "string" ? payload.text : trigger.preview;
}
