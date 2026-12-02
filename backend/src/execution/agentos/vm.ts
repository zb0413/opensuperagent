import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { AgentOs, type AgentOsOptions } from "@rivet-dev/agentos-core";
import type { SandboxConfig } from "../../config.js";
import { VmPathResolver, type VmPaths } from "./path.js";
import { buildVmMountPlan } from "./workspace-sync.js";

export interface AgentOsVmHandle {
  readonly vm: AgentOs;
  readonly paths: VmPaths;
  readonly resolver: VmPathResolver;
  dispose(): Promise<void>;
}

let liveVmCount = 0;

export function activeVmCount(): number {
  return liveVmCount;
}

function trackVm(handle: AgentOsVmHandle): AgentOsVmHandle {
  liveVmCount += 1;
  let disposed = false;
  return {
    vm: handle.vm,
    paths: handle.paths,
    resolver: handle.resolver,
    async dispose() {
      if (disposed) return;
      disposed = true;
      liveVmCount = Math.max(0, liveVmCount - 1);
      await handle.dispose();
    },
  };
}

const FALLBACK_PATH =
  "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";

export async function createAgentOsVm(input: {
  config: SandboxConfig;
  hostWorkspace: string;
  hostSkills?: string | null;
}): Promise<AgentOsVmHandle> {
  if (process.env.OPENSUPERAGENT_AGENTOS_TEST_MODE === "1") {
    if (process.env.NODE_ENV === "production")
      throw new Error("AgentOS test mode is not allowed in production");
    return trackVm(createTestVm(input));
  }

  const plan = buildVmMountPlan(input);
  const environment: Record<string, string> = {
    HOME: plan.paths.root,
    PATH: process.env.PATH ?? FALLBACK_PATH,
    LANG: process.env.LANG ?? "C.UTF-8",
    TERM: process.env.TERM ?? "dumb",
  };
  for (const key of input.config.envAllowlist) {
    const value = process.env[key];
    if (value !== undefined) environment[key] = value;
  }

  let vm: AgentOs;
  try {
    vm = await AgentOs.create({ environment, mounts: plan.mounts } as AgentOsOptions);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const platformHint =
      process.platform === "win32"
        ? " AgentOS 0.4.x does not publish a native sidecar for Windows; run under WSL/Linux/macOS or set AGENTOS_SIDECAR_BIN to a custom binary."
        : "";
    throw new Error(
      `AgentOS VM creation failed (provider=${input.config.provider}, failClosed=${input.config.failClosed}): ${reason}${platformHint}`,
      { cause: error },
    );
  }

  return trackVm({
    vm,
    paths: plan.paths,
    resolver: plan.resolver,
    async dispose() {
      await vm.dispose();
    },
  });
}

let bashAvailable: boolean | undefined;

function testShell(): { command: string; args: string[] } {
  if (process.platform !== "win32") return { command: "/bin/sh", args: ["-c"] };
  if (bashAvailable === undefined) {
    try {
      bashAvailable = spawnSync("bash", ["-c", "true"], { stdio: "ignore" }).status === 0;
    } catch {
      bashAvailable = false;
    }
  }
  return bashAvailable
    ? { command: "bash", args: ["-c"] }
    : { command: process.env.ComSpec ?? "cmd.exe", args: ["/d", "/s", "/c"] };
}

function createTestVm(input: {
  config: SandboxConfig;
  hostWorkspace: string;
  hostSkills?: string | null;
}): AgentOsVmHandle {
  const plan = buildVmMountPlan(input);
  const hostPath = (vmPath: string): string => {
    const workspace = plan.paths.workspace;
    if (vmPath === workspace || vmPath.startsWith(`${workspace}/`))
      return join(input.hostWorkspace, vmPath.slice(workspace.length).replace(/^\/+/, ""));
    const skills = plan.paths.skills;
    if (input.hostSkills && (vmPath === skills || vmPath.startsWith(`${skills}/`)))
      return join(input.hostSkills, vmPath.slice(skills.length).replace(/^\/+/, ""));
    throw new Error(`Path escapes workspace: ${vmPath}`);
  };
  const mock = {
    filesystem: {
      readFile: async (path: string) => readFileSync(hostPath(path)),
      writeFile: async (path: string, content: string | Uint8Array) => {
        const target = hostPath(path);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, content);
      },
      stat: async (path: string) => statSync(hostPath(path)),
      mkdir: async (path: string, options?: { recursive?: boolean }) => {
        mkdirSync(hostPath(path), { recursive: options?.recursive ?? false });
      },
      exists: async (path: string) => existsSync(hostPath(path)),
    },
    process: {
      exec: (
        command: string,
        options: {
          cwd?: string;
          env?: Record<string, string>;
          timeoutMs?: number;
          signal?: AbortSignal;
          onStdout?: (chunk: Uint8Array) => void;
          onStderr?: (chunk: Uint8Array) => void;
        } = {},
      ) =>
        new Promise<{
          outcome: "succeeded" | "failed" | "cancelled" | "timed_out";
          exitCode?: number;
          stdout?: string;
          stderr?: string;
        }>((resolve, reject) => {
          const shell = testShell();
          const child = spawn(shell.command, [...shell.args, command], {
              cwd: input.hostWorkspace,
              env: options.env as NodeJS.ProcessEnv,
              stdio: ["ignore", "pipe", "pipe"],
            },
          );
          let timedOut = false;
          const timer = options.timeoutMs
            ? setTimeout(() => {
                timedOut = true;
                child.kill("SIGKILL");
              }, options.timeoutMs)
            : undefined;
          const onAbort = () => child.kill("SIGKILL");
          if (options.signal) {
            if (options.signal.aborted) onAbort();
            else options.signal.addEventListener("abort", onAbort, { once: true });
          }
          const stdout: Buffer[] = [];
          const stderr: Buffer[] = [];
          child.stdout?.on("data", (chunk: Buffer) => {
            stdout.push(chunk);
            options.onStdout?.(chunk);
          });
          child.stderr?.on("data", (chunk: Buffer) => {
            const decoded = chunk.toString("utf16le");
            if (decoded.includes("wsl:") || decoded.includes("代理配置")) return;
            stderr.push(chunk);
            options.onStderr?.(chunk);
          });
          child.once("error", (error) => {
            if (timer) clearTimeout(timer);
            reject(error);
          });
          child.once("close", (code) => {
            if (timer) clearTimeout(timer);
            if (options.signal?.aborted) {
              resolve({ outcome: "cancelled", exitCode: code ?? undefined });
              return;
            }
            if (timedOut) {
              resolve({ outcome: "timed_out", exitCode: code ?? undefined });
              return;
            }
            resolve({
              outcome: code === 0 ? "succeeded" : "failed",
              exitCode: code ?? undefined,
              stdout: Buffer.concat(stdout).toString("utf8"),
              stderr: Buffer.concat(stderr).toString("utf8"),
            });
          });
        }),
    },
  };
  return {
    vm: mock as unknown as AgentOs,
    paths: plan.paths,
    resolver: plan.resolver,
    async dispose() {},
  };
}
