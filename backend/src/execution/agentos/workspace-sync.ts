import { existsSync, realpathSync } from "node:fs";
import { hostDirMount, type MountConfig } from "@rivet-dev/agentos-core";
import type { SandboxConfig } from "../../config.js";
import { VmPathResolver, type VmPaths } from "./path.js";

export interface VmMountPlan {
  mounts: MountConfig[];
  paths: VmPaths;
  resolver: VmPathResolver;
}

export function buildVmMountPlan(input: {
  config: SandboxConfig;
  hostWorkspace: string;
  hostSkills?: string | null;
}): VmMountPlan {
  const resolver = new VmPathResolver({
    config: input.config,
    hostWorkspace: input.hostWorkspace,
    hostSkills: input.hostSkills,
  });
  const mounts: MountConfig[] = [
    hostDirMount(resolver.paths.workspace, realpathSync(input.hostWorkspace), {
      readOnly: false,
    }),
  ];
  if (input.hostSkills && existsSync(input.hostSkills)) {
    mounts.push(
      hostDirMount(resolver.paths.skills, realpathSync(input.hostSkills), {
        readOnly: true,
      }),
    );
  }
  return { mounts, paths: resolver.paths, resolver };
}
