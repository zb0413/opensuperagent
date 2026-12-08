---
name: spec-writer
description: 计划编写：产出 proposal.md 与 tasks.md，按需补充 specs 与 design，适用于 planned 路径的可批准计划。
---

# Spec writer

## Purpose
为 `planned` 路径生成一份可批准、可执行的短计划，作为唯一执行依据。

## When to use
- 任务已判定为 `planned`（跨模块、公共接口、数据语义或状态机改动）。
- 用户批准前需要明确目标、边界、任务清单与验收条件。

## Procedure
1. 在变更目录下写 `proposal.md`：目标、非目标、验收条件、主要风险，保持简短。
2. 写 `tasks.md`：唯一编号的 checkbox 任务，逐项写明完成条件与验证结果；完成后勾选并注明检查命令与输出摘要。
3. 仅在行为约束或发布基线需要更新时添加 `specs/<capability>/spec.md`；仅在存在真实技术取舍时添加 `design.md`，避免复制已有内容。
4. 计划只描述已授权范围；不确定的细节写成可逆假设并列入开放问题。
5. 若 CLI 可用，运行 `ssf validate <dir>` 检查规划与 delta spec；失败项修复后重写验证结果。
6. 通过 `_submit_result` 提交产物路径与摘要，并把计划交给用户确认一次；批准后再改派 `code-writer`，不要自行跳过批准。

## Deliver
`proposal.md`、`tasks.md` 及按需的 `specs/`、`design.md`；状态为“待批准”，附验证输出。
