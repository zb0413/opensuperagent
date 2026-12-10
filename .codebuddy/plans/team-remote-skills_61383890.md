---
name: team-remote-skills
overview: 为 team pack 增加 config.yml 中的 remoteSkills 声明，启动时通过 `npx skills add` 安装到本地 team 目录并导入技能目录；新增一个使用 grill-with-docs 系列技能的需求分析团队，并保持 worker 的 skills 白名单机制。
todos:
  - id: extend-team-config
    content: 用 [mcp:codegraph] 核对调用链，扩展 TeamSpec 与 config.yml 解析
    status: completed
  - id: implement-installer
    content: 新增安装器，调用 npx skills add 写入 team/skills
    status: completed
    dependencies:
      - extend-team-config
  - id: wire-startup
    content: 在启动导入前安装远程技能，失败即中止
    status: completed
    dependencies:
      - implement-installer
  - id: create-requirements-team
    content: 新建需求分析 team 与 Worker，白名单引用三个技能
    status: completed
    dependencies:
      - extend-team-config
  - id: tests-and-docs
    content: 补测试与文档，并用 [mcp:codegraph] 回归检查影响点
    status: completed
    dependencies:
      - wire-startup
      - create-requirements-team
---

## User Requirements

- 新建一个需求分析团队，使用 `grill me with doc` 类技能，对方案或需求进行连续追问，并沉淀术语表与 ADR。
- 在每个 team 自己的 `config.yml` 中声明远程技能，不在全局配置中维护。
- 启动 `init` / `serve` 时，自动通过类似 `npx skills add` 的方式安装远程技能到该 team 的本地目录。
- 安装后的技能进入现有 Skill Catalog，并仅在 Worker 的 `skills` 白名单显式声明时生效，保持现有机制。

## Product Overview

新增一个面向需求分析的独立 team。该 team 的 Worker 使用 `_skill` 访问远程安装的 `grill-with-docs` 系列技能，在任务中执行追问式需求澄清，并生成结构化需求文档、术语表与架构决策记录。

## Core Features

- Team 级 `config.yml` 支持 `remoteSkills` 声明。
- 启动阶段自动安装远程技能到 team 目录的 `skills/` 子目录。
- 复用现有 `importSeed` 流程导入技能到 Catalog DB。
- 新增需求分析 Worker，白名单引用 `grill-with-docs`、`grilling`、`domain-modeling`。
- 安装过程幂等、可测试、失败时明确中止启动。

## Tech Stack Selection

- 后端沿用现有 Node.js + TypeScript + ESM 架构。
- 配置解析沿用 `yaml` 与 `zod`；测试沿用 Node.js `node:test`。
- 远程安装复用用户指定形态的 `npx skills add` CLI，不新增 npm 依赖。
- 进程调用使用 Node 内置 `node:child_process.spawn`，文件操作使用 `node:fs` / `node:path` / `node:crypto`。

## Implementation Approach

- 在 team 的 `config.yml` 中新增可选 `remoteSkills` 列表；配置项包含 `source`、`skills`、`agent`。`source` 支持 `owner/repo`、带版本后缀的 `owner/repo@tag`、Git URL 等 CLI 原生格式；`skills` 为技能名或 glob；`agent` 默认 `codex`。
- 新增独立安装模块，在启动导入前按配置执行一次 `npx skills add`；由于该 CLI 无自定义项目根目录参数，先安装到 team 下的临时 staging 目录，再把含 `SKILL.md` 的目录复制到 `team/skills/{skill-name}`，供现有 `importSeed` 使用。
- 使用 lock 文件记录配置 hash 与已安装技能名；hash 匹配且目标技能目录存在时跳过，避免每次启动重复联网。配置变化或目录缺失时重新安装，并清理上次 lock 中已不再声明的技能目录。
- 不改变现有技能应用链路：技能进入 Catalog DB 后，任务创建按 Worker 的 `skills` 白名单生成快照，Pizza 与 Pi 运行时再加载并挂载到 Agent。
- 新 team 使用独立 Worker id，避免覆盖 seed team 中现有 `requirements-analysis` Worker 的行为。

## Implementation Notes

- Exact hook points:
- `backend/src/team/loader.ts` already recognizes `config.yml`; extend `parseTeamFile()` to parse and validate `remoteSkills`.
- `backend/src/types.ts` extend `TeamSpec` with optional `remoteSkills`.
- `backend/src/config.ts` extend the `teams` schema so the field is not stripped and types stay consistent.
- `backend/src/cli.ts` in `importTeamPacks()` install remote skills before `importSeed(store, packRoot)`.
- `backend/src/catalog/import.ts` remains unchanged and reuses `skills/` as the local import source.
- `npx` invocation:
- Use argument arrays with `shell: false`; on Windows use `npx.cmd`, elsewhere `npx`.
- Command shape: `skills add <source> --skill <name> --agent <agent> --copy --yes --quiet --no-config --no-gitignore`.
- Pass all configured skills in one invocation per `source` to avoid N+1 network calls.
- Do not pass `--bypass-audit`; avoid shell interpolation; treat `source` and skill names as untrusted input.
- Set a timeout, capture stderr, and throw an actionable error on non-zero exit.
- Reliability:
- Install into staging first, validate every installed directory via existing `parseSkillFrontmatter()` from `backend/src/catalog/import.ts`, then copy to target.
- Clean staging in `finally`; only update lock after all skills are copied successfully.
- Skip installation only when lock hash matches and every expected target skill still has `SKILL.md`.
- Performance:
- Startup cost is dominated by npm/network; lock-based skip is required.
- Staging scan is linear in installed files; no repeated DB lookups or per-skill CLI calls.
- Blast radius:
- Existing teams remain unchanged because `remoteSkills` is optional.
- Worker whitelist semantics remain unchanged.
- New team artifacts are additive.

## Architecture Design

- Configuration layer: `backend/teams/requirements/config.yml` declares team metadata and `remoteSkills`.
- Loader layer: `parseTeamFile()` converts YAML into `TeamSpec.remoteSkills`; `loadTeams()` fills `TeamSpec.root`.
- Installer layer: `backend/src/team/remote-skills.ts` runs `npx skills add`, normalizes output into local `skills/` directories, and manages lock/stale cleanup.
- Startup layer: `importTeamPacks()` installs remote skills, then calls `importSeed()` to import worker definitions and skills.
- Runtime layer: task creation snapshots whitelisted skills; Pizza/Pi load the snapshot and expose `_skill` to the Worker.
- Data flow: `config.yml.remoteSkills` → `TeamSpec` → staging install → `team/skills/` → Catalog DB → task skill snapshot → Agent `_skill`.

## Directory Structure Summary

This change adds team-level remote skill installation, a new requirements-analysis team, tests, and documentation.

```
d:/my_git/opensuperagent/
├── backend/
│   ├── src/
│   │   ├── types.ts
│   │   │   # [MODIFY] Add RemoteSkillSpec and optional TeamSpec.remoteSkills.
│   │   ├── config.ts
│   │   │   # [MODIFY] Extend teams schema with remoteSkills fields.
│   │   ├── team/
│   │   │   ├── loader.ts
│   │   │   │   # [MODIFY] Parse and validate remoteSkills from team.yml/config.yml.
│   │   │   ├── remote-skills.ts
│   │   │   │   # [NEW] Installer: spawn npx skills add, stage output, copy SKILL.md dirs, manage lock and stale cleanup.
│   │   │   └── index.ts
│   │   │       # [MODIFY] Export remote skill installer helpers.
│   │   └── cli.ts
│   │       # [MODIFY] Call installer in importTeamPacks before importSeed for init/serve.
│   ├── teams/
│   │   └── requirements/
│   │       ├── config.yml
│   │       │   # [NEW] Active team config with remoteSkills for mattpocock/skills.
│   │       ├── definitions/
│   │       │   └── requirements-grill.yaml
│   │       │       # [NEW] Requirements-analysis Worker with _skill tool and three-skill whitelist.
│   │       └── .gitignore
│   │           # [NEW] Ignore generated skills/, staging dir, and lock file.
│   ├── config.example.yaml
│   │   # [MODIFY] Document team-level remoteSkills syntax and install behavior.
│   └── test/
│       ├── team-loader.test.ts
│       │   # [MODIFY] Cover remoteSkills parsing and validation.
│       ├── remote-skills.test.ts
│       │   # [NEW] Unit-test installer with fake runner, lock skip, stale cleanup, failure handling.
│       └── team-remote-skills.test.ts
│           # [NEW] Integration test: load team config, install via fake runner, importSeed into catalog.
└── README.md
    # [MODIFY] Add team remoteSkills extension note and new requirements team.
```

## Key Code Structures

- `RemoteSkillSpec` fields: `source: string`, `skills: string[]`, optional `agent?: string`.
- `TeamSpec.remoteSkills?: RemoteSkillSpec[]`.
- Installer API intent: accept `TeamSpec`, optional injectable command runner and logger; return installed skill names; throw on validation, command failure, or invalid `SKILL.md`.
- Lock file intent: store config hash, installed skill names, and source metadata under the team pack.

## Agent Extensions

### MCP

- **codegraph**
- Purpose: Verify all `TeamSpec`, `parseTeamFile`, `loadTeams`, `importTeamPacks`, and skill-import call sites before and after edits.
- Expected outcome: Confirm no affected call site or type usage is missed, reducing regressions in startup and agent skill loading.