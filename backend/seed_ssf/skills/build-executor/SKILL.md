---
name: build-executor
description: 实现执行：按授权范围实现、运行验证并记录进度，适用于 direct 与已批准 planned 任务的编码执行。
---

# Build executor

## Purpose
在已授权范围内实现变更，保存可核对的验证结果，并让计划与实际执行保持一致。

## When to use
- `direct` 任务或已获用户一次批准的 `planned` 任务。
- 缺陷调查完成后的最小修复落地。

## Procedure
1. 读取任务 objective 与变更目录中的 `tasks.md`（若存在）；按编号顺序执行，不越出授权范围。
2. 优先采用测试驱动方式：先写能失败的测试，再实现最小修复；普通调试留在执行阶段。
3. 每项完成后勾选 checkbox，记录验证命令、退出码与结果摘要；失败项保留实际输出，不写成通过。
4. 遇到缺陷或测试失败时加载 `bug-investigator` 技能定位线索并改派 `issue-investigator` 做正式调查；禁止无假设的连续试错。
5. 范围扩大时停止实现，交回 `requirement-manager` 补齐 `proposal.md` / `tasks.md` 并请求一次批准升级到 `planned`。
6. 实现完成后统一改派 `test-runner` 执行测试与最终验证；`planned` 路径测试通过后由 `issue-investigator` 审查完整 Git range。
7. 用 `_submit_result` 提交变更文件、验证命令与结果、任务清单状态及下游 handoff。

## Deliver
可运行的实现、逐项验证记录、明确的下游 Worker；不得声称“已修好”而无命令与退出码。
