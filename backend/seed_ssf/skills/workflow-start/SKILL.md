---
name: workflow-start
description: 任务入口与路径决策：识别新建或恢复变更，选择 direct 或 planned 并建立执行上下文，适用于 spec-superflow 任务启动与恢复。
---

# Workflow start

## Purpose
为 spec-superflow 任务建立唯一执行入口：判断是恢复已有变更还是启动新变更，选择 `direct` 或 `planned`，并把范围、验证方式与下游 Worker 明确下来。

## When to use
- 用户要求按 spec-superflow 启动、恢复或继续一个变更。
- 收到 `changes/<name>` 目录、proposal/tasks 产物或旧版收据，需要判断下一步。
- 普通编码会话不自动加载本技能；只在显式启用工作流时使用。

## Procedure
1. 用 `_read` 检查目标变更目录（默认 `changes/<name>`）及现有产物：`proposal.md`、`tasks.md`、`specs/`、`design.md`、`execution-contract.md`、收据与审查记录。
2. 存在有效执行计划或审批记录时进入恢复分支：沿用既有状态与批准范围，不重置、不重复确认；缺失或损坏的记录必须明确报错，不伪造通过。
3. 新任务按以下规则选路径：意图清楚、影响面可判断、验证可复现 → `direct`；跨模块、公共接口、数据语义、安装器或状态机改动 → `planned`。
4. `direct`：只记录用户请求范围与最终验证命令，不生成规划包与收据；通过 `_submit_result` 的 `handoff` 改派 `code-writer`，objective 中写明范围与验证要求。
5. `planned`：确认 `proposal.md`（目标、非目标、验收、风险）与 `tasks.md`（唯一编号的 checkbox，逐项写明完成条件与检查结果）；按需增加 `specs/` 与 `design.md`。未形成计划时由 `requirement-manager` 直接补齐；计划须经用户一次明确批准后才可执行，后续不重复确认，批准后改派 `code-writer`。
6. 执行中发现范围扩大时，补齐计划并请求一次批准升级到 `planned`，不得静默扩大。
7. 保留用户显式选择的 Worker；`handoff` 使用 `autoDispatch: true`、`relationKind: "reassign"`，并携带 `objective` 与 `reason`。

## Deliver
返回选定路径、变更目录、范围边界、验证命令与下游 Worker；用 `_submit_result` 提交结构化结果，不在 summary 中只写建议的 definition 名称。
