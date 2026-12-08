---
name: contract-builder
description: 旧流程兼容：维护 execution-contract.md 与既有审批义务，仅用于恢复旧版变更。
---

# Contract builder

## Purpose
为旧版 spec-superflow 变更恢复执行契约与审批记录，不把旧约束带入新的 `direct` / `planned` 任务。

## When to use
- 变更目录存在旧收据、旧执行计划或 `execution-contract.md`。
- 需要按原有状态与审批记录继续旧变更时。

## Procedure
1. 读取旧变更的状态、审批记录、审查结果与 `execution-contract.md`；必要时参考旧流程恢复规则文档。
2. 保持原有状态与审批义务，不自动迁移、不重置；缺失或损坏的记录必须明确报错。
3. 仅在契约要求的范围内更新 `execution-contract.md`，记录变更原因与依据。
4. 新 `direct` / `planned` 任务不得调用本技能；识别到旧版产物时只用于恢复分支。
5. 通过 `_submit_result` 提交恢复后的契约状态、未完成义务与下一步 Worker 建议；需要改代码时以 `handoff` 改派 `code-writer`。

## Deliver
可继续的旧契约状态与义务清单；绝不为新任务生成契约。
