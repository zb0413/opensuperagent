import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const npmCli = process.env.npm_execpath;

function loadEnvFiles() {
  if (typeof process.loadEnvFile !== "function") {
    throw new Error(
      "Loading .env files requires Node.js >= 20.12 (project requires >= 22.19).",
    );
  }
  const files = [".env.local", ".env"]
    .map((name) => resolve(root, name))
    .filter(existsSync);
  for (const file of files) {
    process.loadEnvFile(file);
    console.log(`[dev] loaded environment from ${relative(root, file)}`);
  }
}
const windows = process.platform === "win32";

function npm(args, options = {}) {
  if (npmCli && npmCli.endsWith(".js") && existsSync(npmCli)) {
    return spawn(process.execPath, [npmCli, ...args], options);
  }
  return spawn(windows ? "npm.cmd" : "npm", args, {
    ...options,
    shell: windows,
  });
}

function run(args, env = process.env) {
  return new Promise((resolvePromise, reject) => {
    const child = npm(args, { cwd: root, stdio: "inherit", env });
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code === 0) resolvePromise();
      else
        reject(
          new Error(
            `npm ${args.join(" ")} failed (code=${code ?? "null"}, signal=${signal ?? "null"})`,
          ),
        );
    });
  });
}

function terminate(child) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  const exited = new Promise((resolveExit) => child.once("exit", resolveExit));
  if (windows) {
    spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
      stdio: "ignore",
    });
  } else {
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      child.kill("SIGTERM");
    }
  }
  return exited;
}

try {
  loadEnvFiles();

  const installEnv = { ...process.env };
  delete installEnv.npm_config_allow_scripts;
  delete installEnv.npm_config_allowScripts;
  for (const project of ["backend", "frontend"]) {
    const cwd = resolve(root, project);
    const lockfile = resolve(cwd, "package-lock.json");
    const installArgs = ["install", "--prefix", cwd, "--no-audit", "--no-fund"];
    console.log(`[dev] installing ${project} dependencies`);
    if (!existsSync(lockfile)) {
      await run(installArgs, installEnv);
      continue;
    }
    try {
      await run(["ci", "--prefix", cwd, "--no-audit", "--no-fund"], installEnv);
    } catch {
      console.warn(`[dev] npm ci failed for ${project}; retrying with npm install`);
      await run(installArgs, installEnv);
    }
  }

  const children = [
    {
      name: "backend",
      child: npm(["--prefix", resolve(root, "backend"), "run", "dev", "--", "serve"], {
        cwd: root,
        stdio: "inherit",
        detached: !windows,
      }),
    },
    {
      name: "frontend",
      child: npm(["--prefix", resolve(root, "frontend"), "run", "dev"], {
        cwd: root,
        stdio: "inherit",
        detached: !windows,
      }),
    },
  ];

  let stopping = false;
  async function shutdown(code = 0) {
    if (stopping) return;
    stopping = true;
    await Promise.all(children.map(({ child }) => terminate(child)));
    process.exit(code);
  }

  for (const { name, child } of children) {
    child.once("error", (error) => {
      console.error(`[dev] failed to start ${name}:`, error);
      void shutdown(1);
    });
    child.once("exit", (code, signal) => {
      if (!stopping) {
        console.log(`[dev] ${name} exited (code=${code ?? "null"}, signal=${signal ?? "null"})`);
        void shutdown(typeof code === "number" ? code : 1);
      }
    });
  }
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => void shutdown(0));
  }
} catch (error) {
  console.error(`[dev] ${error.message}`);
  process.exit(1);
}
