export { VmPathResolver, type VmPaths } from "./path.js";
export { buildVmMountPlan, type VmMountPlan } from "./workspace-sync.js";
export {
  activeVmCount,
  createAgentOsVm,
  type AgentOsVmHandle,
} from "./vm.js";
export {
  createAgentOsOperations,
  type AgentOsOperations,
  type BashOperationsLike,
  type EditOperationsLike,
  type ReadOperationsLike,
  type WriteOperationsLike,
} from "./operations.js";
export {
  createAgentOsCliCommands,
  type SkillRef,
} from "./cli-commands.js";
export { createAgentOsPiTools } from "./pi-tools.js";
