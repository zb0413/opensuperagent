---
name: seed-ssf-seed-pack
overview: 在 `backend/seed_ssf/` 新建独立种子包：把 spec-superflow v2 的九个技能映射为 OpenSuperAgent 的 skills 与 worker 定义，并新增 `definitions/triagel.yaml` 实现基于置信度的模糊分流；不改动任何现有代码或文件。
todos:
  - id: create-skills
    content: 使用 [skill:skill-creator] 创建九个 spec-superflow 技能文档
    status: completed
  - id: create-worker-defs
    content: 按技能一一对应创建九个 Worker 定义 YAML
    status: completed
    dependencies:
      - create-skills
  - id: create-triagel
    content: 新增 triagel.yaml 实现置信度分流与 handoff 改派
    status: completed
    dependencies:
      - create-skills
      - create-worker-defs
  - id: verify-seed-pack
    content: 校验 YAML、技能引用与 git 变更范围
    status: completed
    dependencies:
      - create-triagel
---

## User Requirements

- 用户原始需求："阅读https://github.com/MageByte-Zero/spec-superflow 新建一个seed_ssf，创建skills和worker定义，triagel.yaml做模糊决策，不去修改代码，只改seed_ssf这个目录"。
- 已确认：新建目录为 `backend/seed_ssf`；`triagel.yaml` 是 `definitions/triagel.yaml` 中的模糊决策 Worker 定义，通过 `systemPrompt` 实现规则/置信度分流并以 handoff 改派。

## Product Overview

新增一个与现有 `backend/seed` 同构的独立种子包，把 spec-superflow v2 的九个职责落地为 OpenSuperAgent 可导入的 skills 与 worker 定义。系统界面和既有运行流程不变，仅提供可手动导入的定义文件。

## Core Features

- 九个技能文档：workflow-start、need-explorer、spec-writer、build-executor、bug-investigator、code-reviewer、spec-merger、release-archivist、contract-builder。
- 九个同名 Worker 定义，覆盖入口选择、需求澄清、计划编写、实现、缺陷调查、审查、规格同步、发布归档与旧流程兼容。
- `triagel` 模糊决策 Worker：依据请求信号计算候选 Worker 置信度，执行阈值判断、tie-break 与 handoff 自动改派。
- 支持 spec-superflow 的 direct、planned、bug、legacy 调用链语义。
- 严格只新增 `backend/seed_ssf/`，不修改代码、配置或任何既有种子文件。

## Tech Stack Selection

- 定义文件：Worker 使用 YAML，Skill 使用 `SKILL.md` 加 YAML frontmatter，沿用 `backend/seed` 的既有 schema。
- 不引入运行时代码、构建步骤或新依赖；全部为静态可导入文本。

## Implementation Approach

- 以 spec-superflow v2 README 的九个 skills 和调用链为蓝本，逐项写成 `backend/seed_ssf/skills/技能名/SKILL.md`；Worker 定义放在 `backend/seed_ssf/definitions/同名.yaml`，字段与现有定义一致（`id`、`description`、`systemPrompt`、`model`、`provider`、`agent_type`、`tools`、`skills`、`cli`）。
- 保留上游技能与 Worker 名称，不增加 `ssf-` 前缀；与现有 Worker ID（backend、coding、research、triage 等）无冲突，`triagel` 按用户指定命名。
- `triagel.yaml` 不拆出额外规则文件：把模糊决策完整编码进 `systemPrompt`，包含信号提取、候选 Worker 置信度评分、阈值与分歧处理、澄清优先规则、handoff JSON 格式。
- 决策时优先遵循用户显式选择的 Worker；信息不足优先 `needs_input`；需要改派时通过 `_submit_result` 的 `handoff` 自动创建下游任务。
- 不修改 `backend/src/cli.ts` 的导入路径，也不修改 `backend/config.example.yaml` 的 `works` 白名单；只在交付说明中给出手动导入命令示例。
- 性能：全部为静态文本，无运行时开销；导入阶段复杂度为定义数与技能数之和。

## Implementation Notes

- 当前工作区已有大量未提交改动，严禁触碰 `backend/src/*`、`backend/test/*`、`frontend/*`、`backend/seed/definitions/triage.yaml` 等既有文件。
- `systemPrompt` 中的 handoff 必须与现有 `triage.yaml` 示例兼容：`targetDefinition`、`objective`、`autoDispatch:true`、`relationKind:"reassign"`、`reason`。
- Worker 的 `skills` 列表必须与对应 SKILL.md frontmatter 的 `name` 完全一致；只读角色只给 `_read`/`_skill`，实现与审查角色按需给 `_write`/`_edit` 与 `cli.allowShell`。
- 不在定义中写密钥；模型与 Provider 沿用现有占位写法 `${DEFAULT_MODEL:- worker-fast}` 与 `${DEFAULT_PROVIDER:- default}`。
- 校验 YAML 语法、必填字段、技能引用一致性，并用 `git status --short` 确认只有新增目录。

## Architecture Design

- 目录结构与 `backend/seed` 同构，便于未来通过 `importSeed` 按种子根目录导入，或通过 `def import` 与 `skill import` 手动逐个导入。
- Router 依据 Worker 的 `description` 选择角色；handoff 来源的输入由系统自动 `start_task` 到指定目标定义，因此 `triagel` 只负责决策与改派，不直接执行下游工作。

## Directory Structure

```
backend/seed_ssf/
├── definitions/
│   ├── triagel.yaml                 # [NEW] id=triagel。systemPrompt 定义信号提取、置信度评分、阈值、tie-break、needs_input 规则与 handoff JSON；只读工具。
│   ├── workflow-start.yaml          # [NEW] 任务入口 Worker。识别新建或恢复，选择 direct/planned，引用 workflow-start 技能并按链改派。
│   ├── need-explorer.yaml           # [NEW] 澄清 Worker。明确目标、非目标、验收标准与可选方案；只读工具。
│   ├── spec-writer.yaml             # [NEW] 计划 Worker。编写 proposal.md、tasks.md，按需补 specs/design；需写文件工具。
│   ├── build-executor.yaml          # [NEW] 实现 Worker。按已授权范围实现、运行验证、记录进度；读写工具与 shell。
│   ├── bug-investigator.yaml        # [NEW] 缺陷 Worker。复现、追踪根因、验证最小修复；读写工具与 shell。
│   ├── code-reviewer.yaml           # [NEW] 审查 Worker。审查完整 Git range 与稳定 issue ID；只读与只读 shell。
│   ├── spec-merger.yaml             # [NEW] 同步 Worker。原子同步 delta specs 到主规格并检测冲突；读写工具。
│   ├── release-archivist.yaml       # [NEW] 归档 Worker。运行最终验证、记录通过或接受风险、处理归档；读写工具与 shell。
│   └── contract-builder.yaml        # [NEW] 兼容 Worker。维护旧变更的 execution-contract.md 与审批义务；读写工具。
└── skills/
    ├── workflow-start/SKILL.md      # [NEW] 入口判断、direct/planned 选择、恢复规则与 handoff 约定。frontmatter 名称为 workflow-start。
    ├── need-explorer/SKILL.md       # [NEW] 澄清问题、边界、成功标准与方案比较，输出实现就绪摘要。
    ├── spec-writer/SKILL.md         # [NEW] proposal.md、tasks.md 编写规范，按需增加 specs 与 design。
    ├── build-executor/SKILL.md      # [NEW] 实现、验证、进度记录、任务清单更新与失败回退说明。
    ├── bug-investigator/SKILL.md    # [NEW] 复现、假设、根因定位、最小修复与验证纪律。
    ├── code-reviewer/SKILL.md       # [NEW] Git range 审查清单、issue ID、严重级别与审查结论格式。
    ├── spec-merger/SKILL.md         # [NEW] delta spec 同步流程、冲突检测与原子性约束。
    ├── release-archivist/SKILL.md   # [NEW] 最终验证、accepted-risk 记录、结果核对与归档步骤。
    └── contract-builder/SKILL.md    # [NEW] 旧版 execution-contract.md 的维护与恢复规则。
```

## Agent Extensions

### Skill

- **skill-creator**
- Purpose: 指导按现有 `SKILL.md` frontmatter 与正文规范编写九个技能文档，确保触发条件清晰、步骤可执行。
- Expected outcome: 九个技能文件结构一致、描述准确，可被 `skill import` 正确加载。