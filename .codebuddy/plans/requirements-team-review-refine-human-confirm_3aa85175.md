---
name: requirements-team-review-refine-human-confirm
overview: 调整 requirements 团队工作流：requirements-grill 无追加问题后转 requirements-review 检查并补充完善，review 具备受限写权限把需求文档打磨到可转交开发；无待确认问题时停在 Waiting for input 交人工最终确认，人工确认后由人工在外部手动分配开发，不自动创建 coding 任务、不改团队 workers。
todos:
  - id: revise-review
    content: 重写 requirements-review.yaml：角色改检查并补充完善，加 _write/_edit，限定写入路径与人工确认收尾规则
    status: completed
  - id: revise-grill
    content: 调整 requirements-grill.yaml 完成条件与交 review 的 handoff objective 语义
    status: completed
  - id: revise-triage-config
    content: 同步 requirements-triage.yaml 路由描述、handoff 示例及 config.yml 团队 description，workers 不变
    status: completed
  - id: verify-flow
    content: 校验 YAML 可解析、跑团队相关测试并走查人工确认闭环无自动建开发任务
    status: completed
    dependencies:
      - revise-review
      - revise-grill
      - revise-triage-config
---

## 用户要求

当需求梳理中没有追加问题时，转交 requirements-review 进行检查和补充完善；目标是产出需求明确、可直接转交开发团队的需求说明；当没有待确认问题时，转交人工做最后确认，确认后由人工在外部手动分配开发团队。

## 产品概述

调整 requirements 团队的需求处理流程，使需求文档从「追问澄清」到「检查并补充完善」再到「人工最终确认」形成完整闭环，最终交付一份可转交开发团队的需求说明；不进入实现阶段，不自动创建开发任务。

## 核心功能

- 无追加问题时，写需求环节自动转交检查环节，并明确「检查并补充完善、形成可转交开发团队需求说明」的目标。
- 检查环节在限定文档范围内直接补充完善：docs/requirements.md、CONTEXT.md、docs/adr/；常规缺口用可逆假设明示并补齐，实质待确认问题以结构化问题请用户回答。
- 需求完备且无待确认问题时，停在「Waiting for input」交人工做最后确认。
- 人工确认后任务正常收尾；转交开发由人工在外部手动完成，不自动创建开发任务，团队 workers 不变。

## Tech Stack Selection

本仓库为 OpenSuperAgent，需求团队由 YAML worker 定义驱动（`systemPrompt` / `tools` / `skills`）。本次为纯配置与提示词调整，复用现有运行时机制（`needs_input` → `waiting`、`submitTaskAnswers` 恢复原任务、`_submit_result` 的 handoff/deferred-handoff），不新增依赖、不改 TypeScript 运行时代码。

## Implementation Approach

修改 4 个 YAML 文件即可完成闭环，策略如下：

- **review 角色升级**：从「只读检查、输出 READY/NOT_READY」改为「检查并补充完善」；`tools` 由 `[_read]` 扩为 `[_read, _write, _edit]`，写入范围严格限定在 `docs/requirements.md`、`CONTEXT.md`、`docs/adr/`。
- **缺口分级处理**：常规细节用可逆假设补齐并在文档明示；影响范围/边界/不可逆决策的实质缺口，通过 `needs_input` + `questions` 请用户回答（不带 handoff）。
- **人工最终确认**：无待确认问题时用 `outcome="needs_input"` 停在 Waiting for input，`notice` 标明已完成并请人工确认，`artifacts` 含 `docs/requirements.md`；**不带 `handoff`、不设 `autoDispatch`**，以确保不会自动创建 coding 任务。
- **确认后收尾**：人工提交确认后 `submitTaskAnswers` 会恢复同一 review 任务；提示词明确此时用 `outcome="completed"`、不再提问、不带 handoff 收尾，转交开发由人工在外部手动完成。
- **链路一致性**：grill 的 handoff objective、triage 的路由描述、团队 description 同步改为「检查并补充完善 → 人工最终确认」语义。
- **性能/可靠性**：仅文案与工具清单变更，无运行时开销与复杂度变化；worker 每次运行仍受既有 `max_calls` 预算约束。

## Implementation Notes (Execution Details)

- review 的 `needs_input` 绝不能携带 `handoff` 或 `autoDispatch`，否则 `WorkerControls`/`HandoffService` 会自动创建下游 coding 任务，违背用户「只停在人工确认」的选择。
- 必须在 review 提示词中写明「人工确认被恢复后再次提交 `completed` 收尾」，否则同一任务被恢复后会再次进入 needs_input 造成循环。
- review 新任务工作区可能没有 `docs/requirements.md`；grill 的 handoff 会把需求文档内联进 objective（Handoff payload），需先把该内容落盘到 `docs/requirements.md` 再补充完善，并在 `artifacts`/`artifactTypes` 返回，保证产物链与人工审核可见。
- 保持向后兼容：不改 `config.yml` 的 `workers`、不给 triage 增加 coding 路由目标；保留 grill 完成时的 `autoDispatch: true` / `relationKind: "handoff"` 与「禁止 handoff 给开发类 Worker」的约束。

## Architecture Design

流程为单向链路 + 人工确认闭环，UI 无变化，仅提示词层调整：

```mermaid
flowchart LR
    A[用户请求] --> B[requirements-triage 分诊]
    B -->|写需求| C[requirements-grill 追问澄清]
    C -->|无追加问题 handoff| D[requirements-review 检查并补充完善]
    D -->|实质待确认问题 needs_input + questions| U[用户补充]
    U --> D
    D -->|无待确认问题 needs_input 人工最终确认| H[Waiting for input 人工审核]
    H -->|提交确认 恢复原任务| D
    D -->|completed 收尾| E[完成 人工在外部手动分配开发团队]
```

## Directory Structure

本次仅修改 requirements 团队定义，共 4 个文件；不新增文件，不改运行时代码与 workers 列表。

```
backend/teams/requirements/
├── config.yml                              # [MODIFY] 更新 description：triage 路由、grill 追问沉淀、review 检查并补充完善至可转交开发、交人工最终确认、人工手动分配开发；workers 保持不变。
└── definitions/
    ├── requirements-triage.yaml            # [MODIFY] 更新 description 与 systemPrompt 中对 review 的描述（由「只读检查、READY/NOT_READY」改为「检查并补充完善、形成可转交开发的需求说明并交人工最终确认」）；同步 grill handoff 示例 objective；保留路由规则与目标集合不变。
    ├── requirements-grill.yaml             # [MODIFY] 完成条件表述对齐「没有追加问题」；将交 review 的 handoff objective 改为「检查并补充完善 docs/requirements.md（及 CONTEXT.md / ADR），形成可转交开发团队的需求说明，无待确认问题时交人工最终确认」；保留 completed + handoff + autoDispatch，禁止 handoff 给开发类 Worker。
    └── requirements-review.yaml            # [MODIFY] 核心改造：description 与角色由「只读」改为「检查并补充完善」；tools 加 _write/_edit（保留 _read）；新增「工作区无 docs/requirements.md 时先把 handoff 内联文档落盘」；检查清单改为「逐项检查并直接补充、常规缺口用可逆假设明示」；判定规则改为「有待确认问题→needs_input+questions；补齐且无待确认问题→needs_input 请人工最终确认」；提交规则明确 needs_input 不带 handoff/autoDispatch、人工确认恢复后提交 completed 收尾、禁止自动创建开发任务；artifacts 含 docs/requirements.md。
```

### Verification (随实现完成)

- YAML 可解析：确认 4 个文件仍通过 `src/team/loader.ts` 的 `parseTeamFile` 校验（workers 含 triage、字段类型正确）。
- 回归：运行 `backend/test/team-remote-skills.test.ts` 等团队相关测试，确认无影响（这些测试用临时 fixture，不依赖本团队 YAML）。
- 流程走查：按「grill 无追加问题 → handoff → review 补齐文档 → needs_input 人工确认 → 恢复后 completed」逐步核对提示词，确认全程无 `handoff` 从 review 指向 coding、无 `autoDispatch`。