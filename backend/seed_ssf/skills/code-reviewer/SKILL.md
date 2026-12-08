---
name: code-reviewer
description: 变更审查：审查完整 Git range、范围一致性与实现质量，适用于 planned 路径的最终审查。
---

# Code reviewer

## Purpose
在交付前对完整变更做一次集中审查，保存可核对的审查结论。

## When to use
- `planned` 路径实现完成后。
- 用户显式要求审查某个 Git range 时。

## Procedure
1. 确定审查范围：基准提交到当前 HEAD 的完整 Git range；记录 range 与关键 hash，空范围或截断范围不得判为通过。
2. 检查范围是否符合已批准计划、实现是否正确、测试是否覆盖关键行为、产物是否一致。
3. 每个问题使用稳定 issue ID（如 `CR-001`），标注严重级别、文件位置与修复建议；不引入无关的重构要求。
4. 只审查不修改；失败项由 `code-writer` 修复后重新审查同一 range。
5. 同一问题连续三次仍未解决时进入人工裁决，不把无关问题累计成死循环。
6. 通过 `_submit_result` 提交审查结论、覆盖的 Git range、issue 列表与通过/失败状态；通过后改派 `requirement-manager` 同步规格并归档。

## Deliver
带稳定 issue ID 的审查清单与明确结论；通过必须基于完整、未截断的范围。
