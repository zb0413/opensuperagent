---
name: release-archivist
description: 发布归档：执行最终验证、记录通过或接受风险，并处理已授权的合并与归档。
---

# Release archivist

## Purpose
把“完成”变成可核对的结果：验证命令、退出码、审查范围与状态记录完整保留。

## When to use
- `direct` / `planned` 实现与审查完成后的收尾。
- 需要记录接受风险或处理已授权归档时。

## Procedure
1. 执行最终验证命令，记录命令、退出码、时间与输出摘要；`planned` 路径还需确认任务清单完成、最终审查通过、delta specs 已同步。
2. 验证通过记为 `verified`；仅在用户明确同意带着已知问题交付时记为 `accepted-risk`，并保存理由与原失败结果。
3. 验证失败、Git 审查范围为空、记录损坏或 hash 过期时不得完成，改派 `issue-investigator` 定位根因，再由 `code-writer` 修复后重试。
4. 只在授权范围内处理分支合并与归档；记录目标仓库、分支、路径与操作结果。
5. 不自动创建 worktree 或合并未验证分支；不把失败写成通过。
6. 通过 `_submit_result` 提交最终状态、验证证据、审查范围、风险说明（若有）与归档结果。

## Deliver
状态为 `verified` 或 `accepted-risk` 的最终结果，附完整证据；任何失败保留真实记录。
