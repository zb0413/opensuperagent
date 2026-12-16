/** Recover goal reservations that are stuck pending/cancelled without a worker. */
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { App } from "../src/app.js";
import { loadConfig } from "../src/config.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
for (const name of [".env.local", ".env"]) {
  const file = resolve(root, name);
  if (existsSync(file)) process.loadEnvFile(file);
}

async function main(): Promise<void> {
  const taskIds = process.argv.slice(2).map((id) => id.trim()).filter(Boolean);
  const config = loadConfig();
  let app: App;
  try {
    app = await App.create(config, { legacyLlm: null });
  } catch (error) {
    if (String(error).includes("database is locked")) {
      throw new Error(
        "Stop the running OpenSuperAgent server before recovering reservations.",
      );
    }
    throw error;
  }
  try {
    const result = await app.recoverReservations(
      taskIds.length > 0 ? taskIds : undefined,
    );
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await app.stop();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
