import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { EventBus } from "../events/bus.js";
import { logger } from "../logging/index.js";
import type { DataPaths } from "../paths.js";
import type { Store } from "../storage/index.js";
import type { Task } from "../types.js";
import {
  GIT_IDENTITY,
  currentBranchAsync,
  hasCommitsAsync,
  isCleanAsync,
  isRepositoryRootAsync,
  runGitAsync,
  tryRunGitAsync,
} from "./git.js";

export type GoalWorkspaceMode = "worktree" | "default";
export type GoalWorkspaceState =
  | "pending"
  | "committed"
  | "merged"
  | "conflict"
  | "blocked";
export type GoalWorkspaceOutcome = "completed" | "failed" | "cancelled";

export interface GoalWorkspaceMeta {
  version: 1;
  mode: GoalWorkspaceMode;
  /** First task of the chain that owns the workspace. */
  rootTaskId: string;
  traceId: string;
  /** Directory the user picked; null for the default workspace. */
  sourceDir: string | null;
  /** Directory the worker actually runs in. */
  worktreePath: string;
  branch: string | null;
  baseRef: string | null;
  state: GoalWorkspaceState;
  detail?: string;
  /** How often the merge was deferred while waiting for the task chain. */
  deferrals?: number;
}

export class GoalWorkspaceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GoalWorkspaceError";
  }
}

export interface GoalWorkspaceDeps {
  store: Store;
  paths: DataPaths;
  events: EventBus;
}

export interface PrepareGoalWorkspaceInput {
  taskId: string;
  traceId: string;
  /** Default workspace path for the task (data root / workspaces / <taskId>). */
  workspacePath: string;
  /** User supplied working directory; empty means the default workspace. */
  workingDir?: string | null;
  /** Direct upstream task of a handoff chain; used when the root is unknown. */
  parentTaskId?: string | null;
  /** Root (main) task of the chain; its workspace is inherited by children. */
  sourceTaskId?: string | null;
}

export interface PreparedGoalWorkspace {
  /** Effective working directory for the task. */
  workspacePath: string;
  branch: string | null;
  meta: GoalWorkspaceMeta;
}

const MAX_DEFERRALS = 3;
const DEFERRAL_DELAY_MS = 10_000;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Keeps every goal under git: the picked directory is turned into a repository,
 * the goal runs inside its own worktree, and successful goals are merged back.
 */
export class GoalWorkspaceService {
  /** Serializes merges that target the same source directory. */
  private readonly mergeQueues = new Map<string, Promise<unknown>>();
  /** Serializes settle handling per task so metadata writes never interleave. */
  private readonly taskQueues = new Map<string, Promise<unknown>>();

  constructor(private readonly deps: GoalWorkspaceDeps) {}

  /** Prepare the git managed workspace for one task. */
  async prepare(
    input: PrepareGoalWorkspaceInput,
  ): Promise<PreparedGoalWorkspace> {
    const inherited = await this.inherit(input);
    if (inherited) return inherited;
    const workingDir = input.workingDir?.trim();
    if (!workingDir) return await this.prepareDefault(input);
    return await this.prepareWorktree(input, workingDir);
  }

  /**
   * Settle a finished goal: successful goals are committed and merged back,
   * failed ones keep their branch and worktree for inspection.
   */
  async finalize(
    taskId: string,
    outcome: GoalWorkspaceOutcome,
  ): Promise<void> {
    await this.withTaskLock(taskId, () => this.finalizeLocked(taskId, outcome));
  }

  /** Replay settle handling for goals interrupted by a restart. */
  async recoverPending(): Promise<number> {
    const tasksDir = this.deps.paths.tasks;
    if (!existsSync(tasksDir)) return 0;
    let recovered = 0;
    for (const entry of readdirSync(tasksDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const taskId = entry.name;
      const meta = this.readMeta(taskId);
      if (!meta || meta.state !== "pending") continue;
      const task = await this.deps.store.tasks.get(taskId);
      if (!task || !this.deps.store.tasks.isTerminal(task.status)) continue;
      const outcome: GoalWorkspaceOutcome =
        task.status === "failed"
          ? "failed"
          : task.status === "cancelled"
            ? "cancelled"
            : "completed";
      await this.finalize(taskId, outcome);
      recovered += 1;
    }
    return recovered;
  }

  private async finalizeLocked(
    taskId: string,
    outcome: GoalWorkspaceOutcome,
  ): Promise<void> {
    const meta = this.readMeta(taskId);
    if (!meta) return;
    if (meta.state === "merged" || meta.state === "committed") return;

    // The stored status wins: a late "cancelled" callback must not overwrite a
    // goal that already completed.
    const task = await this.deps.store.tasks.get(taskId);
    const settled: GoalWorkspaceOutcome = task
      ? task.status === "completed" || task.status === "failed" || task.status === "cancelled"
        ? task.status
        : outcome
      : outcome;

    if (settled !== "completed") {
      this.writeMeta(taskId, {
        ...meta,
        state: "pending",
        detail: `not merged: goal ${settled}`,
      });
      this.emit(
        taskId,
        "info",
        `Goal ${taskId} ${settled}; changes stay in ${meta.worktreePath} for inspection`,
      );
      return;
    }

    const chain = await this.deps.store.tasks.listByTraceId(meta.traceId);
    const open = chain.filter(
      (task) => !this.deps.store.tasks.isTerminal(task.status),
    );
    if (open.length > 0) {
      this.writeMeta(taskId, {
        ...meta,
        state: "pending",
        detail: "waiting for the task chain to finish",
      });
      return;
    }
    const unsuccessful = chain.filter((task) => task.status !== "completed");
    if (unsuccessful.length > 0) {
      this.writeMeta(taskId, {
        ...meta,
        state: "pending",
        detail: "the task chain did not complete successfully",
      });
      this.emit(
        taskId,
        "info",
        `Goal chain ${meta.traceId} did not complete; changes stay in ${meta.worktreePath}`,
      );
      return;
    }

    // A handoff child task is created by the router a moment later; wait for it
    // so the whole chain shares one worktree and one merge.
    const awaitingHandoff = chain.some(
      (task) =>
        task.result?.handoff &&
        !chain.some((child) => child.parentTaskId === task.id),
    );
    if (awaitingHandoff && (meta.deferrals ?? 0) < MAX_DEFERRALS) {
      this.writeMeta(taskId, {
        ...meta,
        state: "pending",
        detail: "waiting for the handoff child task",
        deferrals: (meta.deferrals ?? 0) + 1,
      });
      const timer = setTimeout(() => {
        void this.finalize(taskId, "completed");
      }, DEFERRAL_DELAY_MS);
      timer.unref?.();
      return;
    }

    await this.commitAndMerge(meta, chain);
  }

  readMeta(taskId: string): GoalWorkspaceMeta | null {
    const file = this.deps.paths.goalWorkspaceMeta(taskId);
    if (!existsSync(file)) return null;
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as GoalWorkspaceMeta;
      if (!parsed || parsed.version !== 1) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  /**
   * Validate a user supplied working directory before the goal is accepted:
   * the directory is created when missing and put under git right away.
   */
  async validateWorkingDir(candidate: string): Promise<string> {
    const dir = this.resolveWorkingDir(candidate);
    await this.ensureRepository(dir);
    return dir;
  }

  private async inherit(
    input: PrepareGoalWorkspaceInput,
  ): Promise<PreparedGoalWorkspace | null> {
    // A handoff task shares the main task's workspace, in both default and
    // worktree modes. Prefer the chain root (sourceTaskId) so multi-level
    // chains resolve to the same directory; fall back to the direct parent.
    const candidates = [input.sourceTaskId, input.parentTaskId].filter(
      (value): value is string => !!value && value !== input.taskId,
    );
    for (const candidate of candidates) {
      const parentMeta = this.readMeta(candidate);
      // A missing meta (legacy tasks, reservations) safely falls through.
      if (!parentMeta) continue;
      const meta: GoalWorkspaceMeta = {
        version: 1,
        mode: parentMeta.mode,
        rootTaskId: parentMeta.rootTaskId,
        traceId: input.traceId,
        sourceDir: parentMeta.sourceDir,
        worktreePath: parentMeta.worktreePath,
        branch: parentMeta.branch,
        baseRef: parentMeta.baseRef,
        state: "pending",
        deferrals: 0,
      };
      this.writeMeta(input.taskId, meta);
      return {
        workspacePath: parentMeta.worktreePath,
        branch: parentMeta.branch,
        meta,
      };
    }
    return null;
  }

  /** Default workspace: still managed by git, committed when the goal ends. */
  private async prepareDefault(
    input: PrepareGoalWorkspaceInput,
  ): Promise<PreparedGoalWorkspace> {
    const dir = input.workspacePath;
    mkdirSync(dir, { recursive: true });
    // Git setup must never block goal creation; finalize retries when it fails.
    let detail: string | undefined;
    try {
      await this.ensureRepository(dir);
    } catch (error) {
      detail = `git init failed: ${messageOf(error)}`;
      logger.warn(`[goal-workspace] ${detail} (${dir})`);
    }
    const meta: GoalWorkspaceMeta = {
      version: 1,
      mode: "default",
      rootTaskId: input.taskId,
      traceId: input.traceId,
      sourceDir: dir,
      worktreePath: dir,
      branch: null,
      baseRef: null,
      state: "pending",
      ...(detail ? { detail } : {}),
    };
    this.writeMeta(input.taskId, meta);
    return { workspacePath: dir, branch: null, meta };
  }

  /** Explicit working directory: repository + dedicated worktree. */
  private async prepareWorktree(
    input: PrepareGoalWorkspaceInput,
    workingDir: string,
  ): Promise<PreparedGoalWorkspace> {
    const sourceDir = this.resolveWorkingDir(workingDir);
    await this.ensureRepositoryWithHead(sourceDir);
    const branch = `goal/${input.taskId}`;
    const worktreePath = join(input.workspacePath, "repo");
    mkdirSync(input.workspacePath, { recursive: true });
    if (existsSync(worktreePath)) {
      rmSync(worktreePath, { recursive: true, force: true });
      // Drop stale registrations so a previous run cannot block the new worktree.
      await tryRunGitAsync(sourceDir, ["worktree", "prune"]);
    }
    await runGitAsync(sourceDir, [
      "worktree",
      "add",
      "-b",
      branch,
      worktreePath,
      "HEAD",
    ]);
    const meta: GoalWorkspaceMeta = {
      version: 1,
      mode: "worktree",
      rootTaskId: input.taskId,
      traceId: input.traceId,
      sourceDir,
      worktreePath,
      branch,
      baseRef: "HEAD",
      state: "pending",
    };
    this.writeMeta(input.taskId, meta);
    return { workspacePath: worktreePath, branch, meta };
  }

  /** Validate the requested directory and make sure it exists. */
  private resolveWorkingDir(candidate: string): string {
    const trimmed = candidate.trim();
    if (!trimmed) throw new GoalWorkspaceError("Working directory is required");
    if (/[\u0000-\u001f]/.test(trimmed))
      throw new GoalWorkspaceError(
        "Working directory must not contain control characters",
      );
    const absolute = isAbsolute(trimmed)
      ? resolve(trimmed)
      : resolve(process.cwd(), trimmed);
    if (existsSync(absolute)) {
      if (!statSync(absolute).isDirectory())
        throw new GoalWorkspaceError(
          `Working directory is not a directory: ${absolute}`,
        );
    } else {
      mkdirSync(absolute, { recursive: true });
    }
    return realpathSync.native(absolute);
  }

  /**
   * Make sure the directory is a git repository. Commits are created lazily
   * (finalize or worktree creation) so goal creation stays cheap.
   */
  private async ensureRepository(dir: string): Promise<void> {
    if (existsSync(join(dir, ".git"))) return;
    if (await isRepositoryRootAsync(dir)) return;
    await runGitAsync(dir, ["init"]);
  }

  /** Repository with at least one commit (required to add a worktree). */
  private async ensureRepositoryWithHead(dir: string): Promise<void> {
    await this.ensureRepository(dir);
    if (await hasCommitsAsync(dir)) return;
    await runGitAsync(dir, [...GIT_IDENTITY, "add", "-A"]);
    await runGitAsync(dir, [
      ...GIT_IDENTITY,
      "commit",
      "--allow-empty",
      "-m",
      "chore: initialize workspace",
    ]);
  }

  /** Stage everything and commit; returns true when a commit was created. */
  private async commitAll(dir: string, message: string): Promise<boolean> {
    if (!existsSync(dir)) return false;
    await runGitAsync(dir, [...GIT_IDENTITY, "add", "-A"]);
    const status = await runGitAsync(dir, ["status", "--porcelain"]);
    if (!status.trim()) return false;
    await runGitAsync(dir, [...GIT_IDENTITY, "commit", "-m", message]);
    return true;
  }

  private async commitAndMerge(
    meta: GoalWorkspaceMeta,
    chain: Task[],
  ): Promise<void> {
    if (meta.mode === "default") {
      try {
        await this.ensureRepository(meta.worktreePath);
        const committed = await this.commitAll(
          meta.worktreePath,
          `chore(goal): ${meta.rootTaskId}`,
        );
        this.markChain(chain, meta, {
          state: "committed",
          detail: committed ? "committed to the default workspace" : "no changes",
        });
        this.emit(
          meta.rootTaskId,
          "info",
          committed
            ? `Goal ${meta.rootTaskId} committed in ${meta.worktreePath}`
            : `Goal ${meta.rootTaskId} finished without file changes`,
        );
      } catch (error) {
        // Keep state pending so recovery retries the commit on the next start.
        this.markChain(chain, meta, {
          state: "pending",
          detail: `commit failed: ${messageOf(error)}`,
        });
        this.emit(
          meta.rootTaskId,
          "error",
          `Goal ${meta.rootTaskId} could not be committed in ${meta.worktreePath}: ${messageOf(error)}`,
        );
      }
      return;
    }

    const sourceDir = meta.sourceDir;
    const branch = meta.branch;
    if (!sourceDir || !branch) {
      this.markChain(chain, meta, {
        state: "blocked",
        detail: "missing source directory or branch",
      });
      this.emit(
        meta.rootTaskId,
        "error",
        `Goal ${meta.rootTaskId} cannot be merged: source directory or branch is unknown`,
      );
      return;
    }

    await this.withSourceLock(sourceDir, async () => {
      await this.commitAll(meta.worktreePath, `chore(goal): ${meta.rootTaskId}`);

      if (!(await isCleanAsync(sourceDir))) {
        this.markChain(chain, meta, {
          state: "blocked",
          detail: "the source directory has uncommitted changes",
        });
        this.emit(
          meta.rootTaskId,
          "error",
          `Goal ${meta.rootTaskId} was not merged: ${sourceDir} has uncommitted changes. Commit or stash them, then merge branch ${branch} manually.`,
        );
        return;
      }

      const merged = await tryRunGitAsync(sourceDir, [
        "merge",
        "--no-ff",
        "-m",
        `Merge goal ${meta.rootTaskId}`,
        branch,
      ]);
      if (!merged.ok) {
        await tryRunGitAsync(sourceDir, ["merge", "--abort"]);
        this.markChain(chain, meta, {
          state: "conflict",
          detail: "merge conflict, manual resolution required",
        });
        this.emit(
          meta.rootTaskId,
          "error",
          `Goal ${meta.rootTaskId} hit a merge conflict in ${sourceDir}. Branch ${branch} and worktree ${meta.worktreePath} are kept for manual resolution.`,
        );
        return;
      }

      this.markChain(chain, meta, {
        state: "merged",
        detail: `merged into ${sourceDir}`,
      });
      this.emit(
        meta.rootTaskId,
        "info",
        `Goal ${meta.rootTaskId} merged into ${sourceDir} (branch ${branch}, target ${(await currentBranchAsync(sourceDir)) ?? "HEAD"})`,
      );
    });
  }

  /** Record the final state for every task that shares the worktree. */
  private markChain(
    chain: Task[],
    meta: GoalWorkspaceMeta,
    patch: { state: GoalWorkspaceState; detail: string },
  ): void {
    for (const task of chain) {
      const taskMeta = this.readMeta(task.id);
      if (!taskMeta) continue;
      if (taskMeta.worktreePath !== meta.worktreePath) continue;
      this.writeMeta(task.id, { ...taskMeta, state: patch.state, detail: patch.detail });
    }
  }

  private async withTaskLock<T>(
    key: string,
    run: () => Promise<T>,
  ): Promise<T> {
    const previous = this.taskQueues.get(key) ?? Promise.resolve();
    const result = previous.then(run, run);
    const tracked = result.then(
      () => undefined,
      () => undefined,
    );
    this.taskQueues.set(key, tracked);
    try {
      return await result;
    } finally {
      if (this.taskQueues.get(key) === tracked) this.taskQueues.delete(key);
    }
  }

  private async withSourceLock<T>(
    key: string,
    run: () => Promise<T>,
  ): Promise<T> {
    const previous = this.mergeQueues.get(key) ?? Promise.resolve();
    const result = previous.then(run, run);
    const tracked = result.then(
      () => undefined,
      () => undefined,
    );
    this.mergeQueues.set(key, tracked);
    try {
      return await result;
    } finally {
      if (this.mergeQueues.get(key) === tracked) this.mergeQueues.delete(key);
    }
  }

  private writeMeta(taskId: string, meta: GoalWorkspaceMeta): void {
    const file = this.deps.paths.goalWorkspaceMeta(taskId);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(meta, null, 2)}\n`, "utf8");
  }

  private emit(
    scope: string,
    kind: "info" | "error",
    summary: string,
    payload?: Record<string, unknown>,
  ): void {
    this.deps.events.emit({ scope, kind, summary, payload: payload ?? null });
  }
}
