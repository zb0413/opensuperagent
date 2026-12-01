import { posix } from "node:path";
import type { SandboxConfig } from "../../config.js";
import type { AgentOsVmHandle } from "./vm.js";

export interface BashOperationsLike {
  exec(
    command: string,
    cwd: string,
    options: {
      onData: (data: Buffer) => void;
      signal?: AbortSignal;
      timeout?: number;
      env?: NodeJS.ProcessEnv;
    },
  ): Promise<{ exitCode: number | null }>;
}

export interface ReadOperationsLike {
  readFile(absolutePath: string): Promise<Buffer>;
  access(absolutePath: string): Promise<void>;
}

export interface WriteOperationsLike {
  writeFile(absolutePath: string, content: string): Promise<void>;
  mkdir(dir: string): Promise<void>;
}

export interface EditOperationsLike {
  readFile(absolutePath: string): Promise<Buffer>;
  writeFile(absolutePath: string, content: string): Promise<void>;
  access(absolutePath: string): Promise<void>;
}

export interface AgentOsOperations {
  bash: BashOperationsLike;
  read: ReadOperationsLike;
  write: WriteOperationsLike;
  edit: EditOperationsLike;
}

export function createAgentOsOperations(
  handle: AgentOsVmHandle,
  config: SandboxConfig,
): AgentOsOperations {
  const resolvePath = (raw: string, allowSkills: boolean) =>
    handle.resolver.resolve(raw, { allowSkills });

  const readFile = async (absolutePath: string): Promise<Buffer> =>
    Buffer.from(await handle.vm.filesystem.readFile(resolvePath(absolutePath, true)));

  const access = async (absolutePath: string): Promise<void> => {
    await handle.vm.filesystem.stat(resolvePath(absolutePath, true));
  };

  const writeFile = async (absolutePath: string, content: string): Promise<void> => {
    const target = resolvePath(absolutePath, false);
    await handle.vm.filesystem.mkdir(posix.dirname(target), { recursive: true });
    await handle.vm.filesystem.writeFile(target, content);
  };

  const mkdir = async (dir: string): Promise<void> => {
    await handle.vm.filesystem.mkdir(resolvePath(dir, false), { recursive: true });
  };

  const bash: BashOperationsLike = {
    async exec(command, _cwd, options) {
      const timeoutMs =
        options.timeout && options.timeout > 0
          ? options.timeout
          : config.commandTimeoutMs;
      const env: Record<string, string> = {
        HOME: handle.paths.root,
        PATH: process.env.PATH ?? "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
        LANG: process.env.LANG ?? "C.UTF-8",
        TERM: process.env.TERM ?? "dumb",
      };
      for (const key of config.envAllowlist) {
        const value = options.env?.[key] ?? process.env[key];
        if (value !== undefined) env[key] = value;
      }

      const result = await handle.vm.process.exec(command, {
        cwd: handle.paths.workspace,
        env,
        timeoutMs,
        signal: options.signal,
        onStdout: (chunk) => options.onData(Buffer.from(chunk)),
        onStderr: (chunk) => options.onData(Buffer.from(chunk)),
        output: { capture: "all" },
      });

      if (options.signal?.aborted) throw new Error("aborted");
      if (result.outcome === "timed_out") throw new Error(`timeout:${timeoutMs}`);
      if (result.outcome === "cancelled") throw new Error("aborted");
      if (result.exitCode === undefined && result.outcome !== "succeeded")
        throw new Error(result.error?.message ?? "AgentOS command failed");
      return { exitCode: result.exitCode ?? 0 };
    },
  };

  return {
    bash,
    read: { readFile, access },
    write: { writeFile, mkdir },
    edit: { readFile, writeFile, access },
  };
}
