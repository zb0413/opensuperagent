import { isAbsolute, normalize, resolve } from "node:path";

export function normalizeWorkspaceKey(input?: string): string {
  const target = input?.trim() ? input.trim() : process.cwd();
  const absolute = isAbsolute(target) ? target : resolve(target);
  const normalized = normalize(absolute).replace(/\\/g, "/").replace(/\/+$/, "");
  const key = normalized || "/";
  return process.platform === "win32" ? key.toLowerCase() : key;
}
