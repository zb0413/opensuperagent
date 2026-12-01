import { AsyncLocalStorage } from "node:async_hooks";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { DatabaseConfig } from "../config.js";
import type { PrismaClient as SqlitePrismaClient } from "../generated/prisma-sqlite/index.js";

/** Both generated clients share an identical schema, so the sqlite client type is the canonical contract. */
export type PrismaLikeClient = SqlitePrismaClient;

const require = createRequire(import.meta.url);

interface ClientContext {
  client: PrismaLikeClient;
  inTransaction: boolean;
}

const als = new AsyncLocalStorage<ClientContext>();
let rootClient: PrismaLikeClient | undefined;

/** Set the process-wide root client (called by Store.open). */
export function setRootClient(client: PrismaLikeClient): void {
  rootClient = client;
}

/** Returns the active transaction client when inside Store.transaction, otherwise the root client. */
export function currentClient(): PrismaLikeClient {
  const client = als.getStore()?.client ?? rootClient;
  if (!client) throw new Error("No database client in context. Call Store.open() first.");
  return client;
}

/** Whether the current async context is executing inside Store.transaction. */
export function isInTransaction(): boolean {
  return als.getStore()?.inTransaction ?? false;
}

/** Run fn with the given client as the active context (used by Store.transaction). */
export function runWithClient<T>(client: PrismaLikeClient, fn: () => T, inTransaction = true): T {
  return als.run({ client, inTransaction }, fn);
}

export function resolveDatabaseUrl(config: DatabaseConfig, dataRoot: string): string {
  if (config.url) return config.url;
  if (config.provider === "sqlite") {
    return `file:${join(dataRoot, "state.sqlite").replace(/\\/g, "/")}`;
  }
  throw new Error(
    "PostgreSQL requires database.url to be set in config.yaml or DATABASE_URL environment variable.",
  );
}

function sqliteFilePath(url: string): string | undefined {
  if (!url.startsWith("file:")) return undefined;
  const raw = url.slice("file:".length);
  return raw.startsWith("/") && /^[A-Za-z]:/.test(raw.slice(1))
    ? raw.slice(1)
    : raw;
}

export async function createClient(
  config: DatabaseConfig,
  dataRoot: string,
): Promise<PrismaLikeClient> {
  const url = resolveDatabaseUrl(config, dataRoot);
  if (config.provider === "sqlite") {
    const path = sqliteFilePath(url);
    if (path) mkdirSync(dirname(path), { recursive: true });
    const { PrismaClient } = await import("../generated/prisma-sqlite/index.js");
    return new PrismaClient({ datasources: { db: { url } } }) as PrismaLikeClient;
  }

  const { PrismaClient } = await import("../generated/prisma-postgresql/index.js");
  return new PrismaClient({
    datasources: { db: { url } },
  }) as unknown as PrismaLikeClient;
}

export function prismaCliPath(): string {
  return require.resolve("prisma/build/index.js");
}

export function backendRoot(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
}
