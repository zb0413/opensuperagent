---
name: requirements-team-triage-refactor
overview: 将 backend/teams/requirements 从单 Worker 重构为「triage 路由 + 写需求 Worker + 完整性检查 Worker」三角色协作，检查 Worker 只输出可转交结论、不自动转交开发团队，且不改动 requirements 团队目录之外的文件。
todos:
  - id: update-team-config
    content: 更新 config.yml 注册三角色并保留技能配置
    status: completed
  - id: add-triage-definition
    content: 新增 requirements-triage.yaml 定义入口路由规则
    status: completed
    dependencies:
      - update-team-config
  - id: modify-grill-definition
    content: 改造 requirements-grill.yaml 专注写需求并送入检查
    status: completed
    dependencies:
      - update-team-config
  - id: add-review-definition
    content: 新增 requirements-review.yaml 定义完整性判定输出
    status: completed
    dependencies:
      - update-team-config
  - id: validate-team-pack
    content: 校验三角色 ID、handoff 字段与技能引用
    status: completed
    dependencies:
      - add-triage-definition
      - modify-grill-definition
      - add-review-definition
---

## User Requirements

将 `d:\my_git\opensuperagent\backend\teams\requirements` 从单一角色调整为三角色协作：一个分诊角色负责任务路由，一个角色负责撰写和完善需求，一个角色负责检查需求是否完整、是否达到可转交开发团队的状态。

## Product Overview

需求团队收到任务后，先由分诊角色判断应由“写需求”还是“完整性检查”接手；写需求角色负责把模糊想法沉淀为可评审的需求文档；完整性检查角色按开发准入标准审查需求，给出“可转交”或“不可转交”的明确结论。检查角色只输出结论，不自动创建下游开发任务。

## Core Features

- 入口任务分流：根据任务意图路由到写需求或完整性检查角色。
- 需求撰写：通过追问式澄清沉淀需求文档、术语与关键决策。
- 完整性检查：核对目标、场景、范围、约束、验收标准与遗留问题。
- 可转交结论：输出 `READY` 或 `NOT_READY`，并给出缺口清单或问题。
- 边界控制：检查角色不得自行转交开发团队，不修改业务代码。

## Tech Stack Selection

- 复用 OpenSuperAgent 现有团队包机制：团队 `config.yml`、Worker definition YAML、已有本地与远程技能。
- 不修改后端运行时代码、测试、`backend/config.yaml`、`seed` 或 `seed_ssf` 团队。
- 角色 ID 按用户确认的推荐命名：`requirements-triage`、`requirements-grill`、`requirements-review`。

## Implementation Approach

采用“入口分流 + 需求撰写 + 完整性检查”的职责拆分方案。`requirements-triage` 只做任务分流，通过 `_submit_result` 的 `handoff` 将任务派给本团队内唯一目标；`requirements-grill` 保留现有 ID 和技能链，专注写需求；`requirements-review` 只读审查需求文档并输出结论，禁止提交任何开发转交指令。

关键决策：

- 修改范围严格限制在 `backend/teams/requirements` 目录，避免影响其他团队和运行时。
- `config.yml` 必须把 `requirements-triage` 同时列入 `triage` 与 `workers`，符合现有 loader 约束。
- 系统默认工作区按任务隔离，只有 handoff 链路会传递产物，因此 `requirements-grill` 在需求文档就绪后应通过 `handoff` 交给 `requirements-review`，保证文档内容被内联到检查任务。
- `requirements-review` 不提交 `handoff`，符合用户选择的“仅输出可转交结论”。
- 当用户信息不足时，写需求或检查角色统一使用 `needs_input + questions` 提问，不得只在 `notice` 中写问题。

Performance and reliability:

- 本任务仅改提示词与配置，无运行时热路径、无算法复杂度变化、无额外 I/O。
- 通过固定目标 ID、固定 `artifactTypes` 和禁用检查角色转交，降低误派发与产物丢失风险。
- 保持 `remoteSkills` 与 `.remote-skills.lock.json` 不变，避免技能安装状态和导入行为漂移。

## Implementation Notes

- `requirements-triage` 只允许目标为 `requirements-grill` 或 `requirements-review`；不得转发给自己，不得直接写需求或审查需求。
- `requirements-triage` 必须使用 `outcome=completed` 且提交 `handoff`，字段包含 `targetDefinition`、`objective`、`autoDispatch=true`、`relationKind=handoff`、`reason`；续接任务按系统规则使用 `relationKind=continue`。
- `requirements-grill` 完成文档后提交 `outcome=completed`，`artifacts` 包含 `docs/requirements.md`，`artifactTypes` 包含 `requirements-document`，并 `handoff` 到 `requirements-review`。
- `requirements-grill` 遇到阻塞问题时使用 `needs_input + questions` 且不携带 `handoff`。
- `requirements-review` 检查清单至少覆盖：背景与目标、用户与场景、功能需求、非功能需求、约束与假设、可观察验收标准、遗留问题、术语一致性。
- `requirements-review` 的 `READY` 输出使用 `outcome=completed`，`notice` 标明“READY, 可转交开发团队，未自动转交”，`summary` 给出简明依据；`NOT_READY` 且需要用户补充时使用 `needs_input + questions`。
- 不增加日志、不增加 shell 权限；新定义沿用现有 `model`、`provider`、`agent_type` 与 `cli.allowShell: false`。

## Architecture Design

- 入口层：`requirements-triage` 读取少量上下文，判断任务处于“写需求”还是“检查完整性”阶段，并提交唯一 handoff。
- 撰写层：`requirements-grill` 加载 `grill-with-docs`，按需加载 `grilling` 和 `domain-modeling`，写入 `docs/requirements.md`、`CONTEXT.md` 和必要的 ADR。
- 检查层：`requirements-review` 只读审查 handoff 内联文档或工作区内需求文档，输出 `READY` 或 `NOT_READY`，不创建下游任务。
- 产物链路：`artifactTypes=requirements-document` 保证 handoff 选择需求文档并内联给检查角色。
- 团队边界：Router 会自动为 triage 追加 team scope 提示，新配置中的三个 ID 必须全部属于 `requirements` 团队 workers。

## Directory Structure

```text
d:\my_git\opensuperagent\backend\teams\requirements\
├── config.yml
│   # [MODIFY] 将 triage 改为 requirements-triage；workers 注册 requirements-triage、
│   # requirements-grill、requirements-review 三个 ID；更新 description 表达三角色分工；
│   # 保持 active=true、id=requirements 与 remoteSkills 原样不变。
├── definitions\
│   ├── requirements-triage.yaml
│   │   # [NEW] 分诊定义。只做入口路由，目标仅限 requirements-grill 与 requirements-review；
│   │   # 使用 _submit_result 提交 handoff；禁止写文件、禁止写需求、禁止自行检查需求；
│   │   # 处理续接任务时按系统给定目标使用 relationKind=continue。
│   ├── requirements-grill.yaml
│   │   # [MODIFY] 保留 ID 与技能链，移除“本团队只有一个 Worker”等旧约束；
│   │   # 明确为纯需求撰写角色；文档就绪后 handoff 到 requirements-review；
│   │   # 需要用户补充时用 needs_input + questions，禁止直接转交开发团队。
│   └── requirements-review.yaml
│       # [NEW] 完整性检查定义。只读审查需求文档与 handoff 内容；
│       # 输出 READY / NOT_READY 与缺口清单；禁止 handoff、禁止修改文件；
│       # READY 时仅表示“可转交开发团队”，不自动创建开发任务。
├── skills\
│   ├── domain-modeling\        # [UNCHANGED] 继续供写需求角色使用。
│   ├── grilling\               # [UNCHANGED] 继续供写需求角色使用。
│   └── grill-with-docs\        # [UNCHANGED] 继续作为写需求主技能。
└── .remote-skills.lock.json     # [UNCHANGED] 远程技能锁保持不变。
```

## Key Code Structures

```
{
  "outcome": "completed",
  "notice": "...",
  "summary": "...",
  "handoff": {
    "targetDefinition": "requirements-grill or requirements-review",
    "objective": "...",
    "artifactTypes": ["requirements-document"],
    "autoDispatch": true,
    "relationKind": "handoff or continue",
    "reason": "..."
  }
}
```

- `requirements-review` 的成功结果不得包含 `handoff` 字段。
- `needs_input` 结果中的 `questions` 每项需包含 `id`、`type`、`prompt`、`options`、`required`，文本输入可包含 `placeholder`。