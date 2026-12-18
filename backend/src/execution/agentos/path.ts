import { existsSync, lstatSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, posix, relative } from "node:path";
import type { SandboxConfig } from "../../config.js";

export interface VmPaths {
  root: string;
  workspace: string;
  skills: string;
}

export interface VmPathResolverInput {
  config: SandboxConfig;
  hostWorkspace: string;
  hostSkills?: string | null;
}

export interface ResolveOptions {
  allowSkills?: boolean;
  cwd?: string;
}

function normalizeVmPath(value: string): string {
  return posix.normalize(value.startsWith("/") ? value : `/${value}`);
}

function isWithin(root: string, candidate: string): boolean {
  const rel = posix.relative(root, candidate);
  return rel === "" || (!rel.startsWith("..") && !posix.isAbsolute(rel));
}

function hostVariants(value: string): string[] {
  const normalized = value.replace(/\\/g, "/").replace(/\/+$/, "");
  return [value, normalized];
}

export class VmPathResolver {
  readonly paths: VmPaths;

  constructor(private readonly input: VmPathResolverInput) {
    this.paths = {
      root: normalizeVmPath(input.config.vmRoot),
      workspace: normalizeVmPath(input.config.workspaceMount),
      skills: normalizeVmPath(input.config.skillsMount),
    };
  }

  resolve(rawPath: string, options: ResolveOptions = {}): string {
    const raw = rawPath.trim();
    if (!raw) throw new Error("Path is required");
    const cwd = options.cwd ? normalizeVmPath(options.cwd) : this.paths.workspace;

    const allowSkills = options.allowSkills ?? false;
    if (raw === "~" || raw.startsWith("~/")) {
      return this.assertAllowed(
        posix.join(this.paths.workspace, raw === "~" ? "" : raw.slice(2)),
        allowSkills,
        rawPath,
      );
    }

    if (raw.startsWith("/"))
      return this.assertAllowed(normalizeVmPath(raw), allowSkills, rawPath);

    const absolute = this.tryHostPath(raw, allowSkills);
    if (absolute) return absolute;

    const vmMountPath = this.tryDriveVmPath(raw, allowSkills);
    if (vmMountPath) return this.assertAllowed(vmMountPath, allowSkills, rawPath);

    if (/^[A-Za-z]:[\\/]/.test(raw) || raw.startsWith("\\\\"))
      throw new Error(`Path escapes workspace: ${rawPath}`);

    return this.assertAllowed(
      posix.resolve(cwd, raw.replace(/\\/g, "/")),
      allowSkills,
      rawPath,
    );
  }

  resolveHostPath(hostPath: string, allowSkills = false): string {
    const mapped = this.tryHostPath(hostPath, allowSkills);
    if (!mapped)
      throw new Error(`Path escapes workspace: ${hostPath}`);
    return mapped;
  }

  private tryHostPath(raw: string, allowSkills: boolean): string | undefined {
    const roots: Array<[string, string]> = [
      [this.input.hostWorkspace, this.paths.workspace],
    ];
    if (allowSkills && this.input.hostSkills)
      roots.push([this.input.hostSkills, this.paths.skills]);

    for (const [hostRoot, vmRoot] of roots) {
      for (const variant of hostVariants(hostRoot)) {
        if (raw !== variant && !raw.startsWith(`${variant}/`) && !raw.startsWith(`${variant}\\`))
          continue;
        const rest = raw
          .slice(variant.length)
          .replace(/\\/g, "/")
          .replace(/^\/+/, "");
        return this.assertAllowed(posix.join(vmRoot, rest), allowSkills, raw);
      }
    }
    return undefined;
  }

  /**
   * Pi SDK resolves tool paths with Node's path.resolve before calling our
   * operations. On Windows that turns a VM mount path such as /skills/A.md
   * into D:\skills\A.md. Recognize the drive-prefixed form of the configured
   * VM mounts and map it back to the VM path; the caller still runs the full
   * assertAllowed() scope check.
   */
  private tryDriveVmPath(raw: string, allowSkills: boolean): string | undefined {
    if (!/^[A-Za-z]:[\\/]/.test(raw)) return undefined;
    const candidate = normalizeVmPath(raw.slice(2).replace(/\\/g, "/"));
    const roots = allowSkills
      ? [this.paths.workspace, this.paths.skills]
      : [this.paths.workspace];
    for (const root of roots) {
      if (isWithin(root, candidate)) return candidate;
      if (
        process.platform === "win32" &&
        isWithin(root.toLowerCase(), candidate.toLowerCase())
      )
        return `${root}${candidate.slice(root.length)}`;
    }
    return undefined;
  }

  private toHostPath(vmPath: string, allowSkills: boolean): string | undefined {
    const workspace = this.paths.workspace;
    if (vmPath === workspace || vmPath.startsWith(`${workspace}/`)) {
      const rest = vmPath.slice(workspace.length).replace(/^\/+/, "");
      return rest ? join(this.input.hostWorkspace, rest) : this.input.hostWorkspace;
    }
    const skills = this.paths.skills;
    if (allowSkills && this.input.hostSkills && (skills === vmPath || vmPath.startsWith(`${skills}/`))) {
      const rest = vmPath.slice(skills.length).replace(/^\/+/, "");
      return rest ? join(this.input.hostSkills, rest) : this.input.hostSkills;
    }
    return undefined;
  }

  private assertHostScope(vmPath: string, allowSkills: boolean, rawPath: string): void {
    const hostPath = this.toHostPath(vmPath, allowSkills);
    if (!hostPath) return;
    let cursor = hostPath;
    while (true) {
      const stat = lstatSync(cursor, { throwIfNoEntry: false });
      if (stat?.isSymbolicLink()) {
        try {
          realpathSync.native(cursor);
        } catch {
          throw new Error(`Path escapes workspace: ${rawPath}`);
        }
      }
      if (dirname(cursor) === cursor) break;
      cursor = dirname(cursor);
    }
    let existing = hostPath;
    while (!existsSync(existing) && dirname(existing) !== existing)
      existing = dirname(existing);
    if (!existsSync(existing)) return;
    const realTarget = realpathSync.native(existing);
    const hostRoots = [this.input.hostWorkspace];
    if (allowSkills && this.input.hostSkills) hostRoots.push(this.input.hostSkills);
    const contained = hostRoots.some((root) => {
      if (!existsSync(root)) return false;
      const realRoot = realpathSync.native(root);
      const rel = relative(realRoot, realTarget);
      const normalized = process.platform === "win32" ? rel.toLowerCase() : rel;
      return (
        normalized === "" ||
        (!normalized.startsWith("..") && !isAbsolute(normalized))
      );
    });
    if (!contained) throw new Error(`Path escapes workspace: ${rawPath}`);
  }

  private assertAllowed(
    candidate: string,
    allowSkills: boolean,
    rawPath: string,
  ): string {
    const normalized = normalizeVmPath(candidate);
    const roots = allowSkills
      ? [this.paths.workspace, this.paths.skills]
      : [this.paths.workspace];
    if (!roots.some((root) => isWithin(root, normalized)))
      throw new Error(`Path escapes workspace: ${rawPath}`);
    this.assertHostScope(normalized, allowSkills, rawPath);
    return normalized;
  }
}
