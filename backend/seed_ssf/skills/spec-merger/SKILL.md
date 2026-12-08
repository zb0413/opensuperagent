---
name: spec-merger
description: 规格同步：原子合并 delta spec 到主规格库并检测冲突，适用于存在 specs 增量的变更完成前。
---

# Spec merger

## Purpose
把变更里的 delta specs 原子同步到发布基线，避免半合并或静默覆盖。

## When to use
- 变更目录包含 `specs/<capability>/spec.md` 增量且需要发布基线更新。
- 完成前需要确认主规格库与变更一致。

## Procedure
1. 列出变更中的 delta specs，逐项读取新增、修改与删除的条款。
2. 与主规格库对应能力文档比较，识别冲突、重复或语义漂移；冲突必须先解决，不自动猜测归属。
3. 以“全部成功或全部不写”为原则执行同步；任一项失败时回滚本轮全部改动并保留冲突清单。
4. 记录同步前后的文件路径与差异摘要；如 CLI 可用，运行 `ssf sync <dir>` 并保存输出。
5. 通过 `_submit_result` 提交同步结果、冲突处理说明与产物路径；完成后交回 `requirement-manager` 记录状态并归档。

## Deliver
原子同步后的主规格文件、冲突清单（若有）与验证输出；无 delta specs 时不调用本技能。
