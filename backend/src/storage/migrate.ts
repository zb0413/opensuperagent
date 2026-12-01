import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DatabaseConfig } from "../config.js";
import { backendRoot, prismaCliPath, resolveDatabaseUrl } from "./client.js";

/** Run Prisma migrations for the configured provider at startup. */
export function migrate(config: DatabaseConfig, dataRoot: string): void {
  const url = resolveDatabaseUrl(config, dataRoot);

  if (config.provider === "sqlite" && url.startsWith("file:")) {
    const raw = url.slice("file:".length);
    const path = /^[A-Za-z]:/.test(raw) ? raw : raw.replace(/^\//, "");
    mkdirSync(dirname(path), { recursive: true });
  }

  const schemaPath = join(backendRoot(), "prisma", config.provider, "schema.prisma");
  const env = { ...process.env, DATABASE_URL: url };
  const result = spawnSync(
    process.execPath,
    [prismaCliPath(), "migrate", "deploy", "--schema", schemaPath],
    { cwd: backendRoot(), env, stdio: "pipe", encoding: "utf8" },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
    throw new Error(`Prisma migration failed (exit code ${result.status ?? 1}): ${detail}`);
  }
}
