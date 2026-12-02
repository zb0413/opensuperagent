import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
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
const usePnpm = hasPnpm();

function hasPnpm() {
  return spawnSync("pnpm", ["--version"], { stdio: "ignore", shell: true }).status === 0;
}

function packageManager(args, options = {}) {
  if (usePnpm) {
    return spawn("pnpm", args, { ...options, shell: true });
  }
  return npm(args, options);
}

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
    const child = packageManager(args, { cwd: root, stdio: "inherit", env });
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code === 0) resolvePromise();
      else
        reject(
          new Error(
            `${usePnpm ? "pnpm" : "npm"} ${args.join(" ")} failed (code=${code ?? "null"}, signal=${signal ?? "null"})`,
          ),
        );
    });
  });
}

function forwardChildOutput(prefix, stream, sink) {
  let buffer = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk) => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf("\n")) !== -1) {
      sink.write(`${prefix}${buffer.slice(0, newline)}\n`);
      buffer = buffer.slice(newline + 1);
    }
  });
  stream.on("end", () => {
    if (buffer) {
      sink.write(`${prefix}${buffer}\n`);
      buffer = "";
    }
  });
}

function forwardChildLogs(name, child) {
  const prefix = `[${name}] `;
  if (child.stdout) forwardChildOutput(prefix, child.stdout, process.stdout);
  if (child.stderr) forwardChildOutput(prefix, child.stderr, process.stderr);
}

function md5(file) {
  return createHash("md5").update(readFileSync(file)).digest("hex");
}

function needsInstall(cwd) {
  const checksumFile = resolve(cwd, "package.json.md5");
  const current = md5(resolve(cwd, "package.json"));
  if (!existsSync(resolve(cwd, "node_modules"))) {
    return { needed: true, created: false, current, checksumFile };
  }
  if (!existsSync(checksumFile)) {
    writeFileSync(checksumFile, current);
    return { needed: false, created: true, current, checksumFile };
  }
  const previous = readFileSync(checksumFile, "utf8").trim();
  return { needed: previous !== current, created: false, current, checksumFile };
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

const HEALTH_TIMEOUT_MS = 60_000;
const HEALTH_POLL_MS = 250;

function parseListen(listen) {
  if (listen.startsWith("[")) {
    const closing = listen.indexOf("]");
    if (closing <= 1 || !listen.slice(closing + 1).startsWith(":")) {
      throw new Error(`Invalid console.listen: ${listen}`);
    }
    return {
      host: listen.slice(1, closing),
      port: Number(listen.slice(closing + 2)),
    };
  }
  const separator = listen.lastIndexOf(":");
  if (separator === -1) return { host: "127.0.0.1", port: Number(listen) };
  return {
    host: listen.slice(0, separator),
    port: Number(listen.slice(separator + 1)),
  };
}

async function backendHealthUrl() {
  const backendDir = resolve(root, "backend");
  const explicit = process.env.OPENSUPERAGENT_CONFIG;
  const candidates = explicit
    ? [resolve(backendDir, explicit)]
    : [
        resolve(backendDir, "config.yaml"),
        resolve(homedir(), ".opensuperagent", "config.yaml"),
      ];
  const configPath = candidates.find(existsSync);
  let listen = "127.0.0.1:7420";

  if (configPath) {
    const source = readFileSync(configPath, "utf8");
    try {
      const { parse } = await import("yaml");
      const config = parse(source);
      if (typeof config?.console?.listen === "string" && config.console.listen.trim()) {
        listen = config.console.listen.trim();
      }
    } catch {
      const match = source.match(
        /^console:[^\r\n]*\r?\n[\s\S]*?^[ \t]+listen:[ \t]*([^\r\n#]+)/m,
      );
      if (match) listen = match[1].trim().replace(/^["']|["']$/g, "");
    }
  }

  const { host, port } = parseListen(listen);
  const loopback =
    host === "0.0.0.0" ? "127.0.0.1" : host === "::" ? "::1" : host;
  const hostname = loopback.includes(":") ? `[${loopback}]` : loopback;
  return `http://${hostname}:${port}/health`;
}

async function waitForBackendHealth(backend, url) {
  const deadline = Date.now() + HEALTH_TIMEOUT_MS;
  let lastError = "no response yet";

  while (Date.now() < deadline) {
    if (backend.exitCode !== null || backend.signalCode !== null) {
      throw new Error(
        `backend exited before health check passed (code=${backend.exitCode ?? "null"}, signal=${backend.signalCode ?? "null"})`,
      );
    }
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2_000) });
      if (response.ok) {
        const body = await response.json();
        if (body?.ok === true) return;
        lastError = `unexpected health response: ${JSON.stringify(body)}`;
      } else {
        lastError = `HTTP ${response.status}`;
      }
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, HEALTH_POLL_MS));
  }

  throw new Error(
    `backend health check timed out after ${HEALTH_TIMEOUT_MS / 1_000}s (${url}): ${lastError}`,
  );
}

try {
  loadEnvFiles();

  const installEnv = { ...process.env };
  delete installEnv.npm_config_allow_scripts;
  delete installEnv.npm_config_allowScripts;
  for (const project of ["backend", "frontend"]) {
    const cwd = resolve(root, project);
    const { needed, created, current, checksumFile } = needsInstall(cwd);
    if (!needed) {
      console.log(
        `[dev] ${project} ${created ? "created package.json.md5, skipping install" : "package.json unchanged, skipping install"}`,
      );
      continue;
    }
    const args = usePnpm
      ? ["--dir", cwd, "install"]
      : ["install", "--prefix", cwd, "--no-audit", "--no-fund"];
    console.log(`[dev] installing ${project} dependencies with ${usePnpm ? "pnpm" : "npm"}`);
    await run(args, installEnv);
    writeFileSync(checksumFile, current);
    console.log(`[dev] updated ${relative(root, checksumFile)}`);
  }

  const children = [];
  let stopping = false;

  async function shutdown(code = 0) {
    if (stopping) return;
    stopping = true;
    await Promise.all(children.map(({ child }) => terminate(child)));
    process.exit(code);
  }

  function track(name, child) {
    children.push({ name, child });
    forwardChildLogs(name, child);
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
    return child;
  }

  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => void shutdown(0));
  }

  const backend = track(
    "backend",
    npm(["--prefix", resolve(root, "backend"), "run", "dev", "--", "serve"], {
      cwd: root,
      stdio: ["ignore", "pipe", "pipe"],
      detached: !windows,
    }),
  );

  const healthUrl = await backendHealthUrl();
  console.log(`[dev] waiting for backend health check: ${healthUrl}`);
  try {
    await waitForBackendHealth(backend, healthUrl);
    console.log("[dev] backend is ready");
  } catch (error) {
    console.error(`[dev] ${error.message}`);
    await shutdown(1);
    process.exit(1);
  }

  track(
    "frontend",
    npm(["--prefix", resolve(root, "frontend"), "run", "dev"], {
      cwd: root,
      stdio: ["ignore", "pipe", "pipe"],
      detached: !windows,
    }),
  );
} catch (error) {
  console.error(`[dev] ${error.message}`);
  process.exit(1);
}
