import type { AppConfig } from "../config.js";
import {
  createRedactor,
  type Redactor,
  type RedactorOptions,
} from "./redactor.js";
import { createSafeLogger, type SafeLogger } from "./logger.js";

export { createRedactor, REDACTED } from "./redactor.js";
export type { Redactor, RedactorOptions } from "./redactor.js";
export { createSafeLogger } from "./logger.js";
export type { SafeLogger } from "./logger.js";

const CONFIG_SECRET_KEY =
  /(api[-_]?key|token|secret|password|passwd|authorization|credential|encrypt[-_]?key|verification[-_]?token|outbound[-_]?secret)/i;

/** Collect literal secrets from the parsed app config for the redactor. */
export function configSecrets(config: AppConfig): string[] {
  const secrets = new Set<string>();
  const add = (value: unknown): void => {
    if (typeof value === "string" && value.length >= 4) secrets.add(value);
  };

  add(config.console.admin_token);
  if (typeof config.database.url === "string" && config.database.url.includes("://"))
    add(config.database.url);

  const walk = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    for (const [key, item] of Object.entries(node)) {
      if (CONFIG_SECRET_KEY.test(key)) add(item);
      else if (item && typeof item === "object") walk(item);
    }
  };

  walk(config.providers);
  walk(config.connections);
  walk(config.mcpServers);
  return [...secrets];
}

/** Create a redactor seeded with both runtime settings and config secrets. */
export function createAppRedactor(
  settingsSecrets: () => string[],
  config: AppConfig,
): Redactor {
  const options: RedactorOptions = {
    enabled: config.logging.redact,
    secrets: () => [...settingsSecrets(), ...configSecrets(config)],
  };
  return createRedactor(options);
}

let activeRedactor: Redactor = createRedactor();
let activeLogger: SafeLogger = createSafeLogger(activeRedactor);

/** Bind the app-wide redactor to the shared safe logger. */
export function configureLogging(redactor: Redactor): SafeLogger {
  activeRedactor = redactor;
  activeLogger = createSafeLogger(redactor);
  return activeLogger;
}

export function getRedactor(): Redactor {
  return activeRedactor;
}

export function getLogger(): SafeLogger {
  return activeLogger;
}

/** Forwarding logger so callers never cache a stale redactor. */
export const logger: SafeLogger = {
  error: (...parts) => getLogger().error(...parts),
  warn: (...parts) => getLogger().warn(...parts),
  info: (...parts) => getLogger().info(...parts),
  debug: (...parts) => getLogger().debug(...parts),
  log: (...parts) => getLogger().log(...parts),
};
