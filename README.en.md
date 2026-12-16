# OpenSuperAgent

**An open-source implementation of DeepSeek's Super-agent design.**

[English](README.en.md) | [简体中文](README.md)

Inspired by the DeepSeek Harness team's [Super-agent Design Exploration: Toward More Autonomous Agent Systems](https://mp.weixin.qq.com/s/zoS7GlReWPhfCjENGxXCdg), I build OpenSuperAgent: a self-hosted, open-source implementation of the Super-agent concept.

The goal: an agent that picks up messages from your workflow, keeps track of each task, and moves multiple jobs forward. Give it a goal, add direction along the way, and check in to review progress and results.

The project is still in its early stages. Join in to explore and improve it.

## Project structure

- `backend/`: CLI, API, task runtime, tests, seed data, and default configuration. Build output lives in `backend/dist`.
- `frontend/`: React / Vite console. Builds write to `backend/dist/frontend`, which the backend serves as static assets.
- `scripts/`: root scripts for development startup and release verification.

## Try it

Requires **Node.js >= 22.19.0** and access to a model API.

```sh
npm install -g opensuperagent
opensuperagent init
opensuperagent serve
```

Open [http://127.0.0.1:7420](http://127.0.0.1:7420). Under **System settings → Models and Provider**, add a provider, API key, and model, then configure Router and Worker routes. Submit your first task from the console.

## Make it yours

Start with three built-in teams — developer, devops, and requirements — covering feature development, test-driven fixes, documentation, requirements analysis, and release operations. Add your own roles and working methods:

| Extension | Start here |
| --- | --- |
| Worker: role, tools, and model | [`backend/teams/developer/definitions`](backend/teams/developer/definitions) (`.yaml`/`.yml`/`.json`, YAML wins for same name) |
| Skill: reusable instructions and resources | [`backend/teams/developer/skills`](backend/teams/developer/skills) (`SKILL.md` frontmatter can be overridden by `skill.yaml`) |
| Instance configuration | [`backend/config.example.yaml`](backend/config.example.yaml) |

```sh
opensuperagent def import ./my-worker.yaml
opensuperagent skill import ./my-skill
```

Worker definitions support both YAML and JSON. When both formats exist with the same base name (e.g. `backend.yaml` and `backend.json`), YAML wins. On ID conflicts across files, YAML definitions are applied last and override JSON ones. A `skill.yaml`/`skill.yml` inside a skill directory overrides `name` and `description` from `SKILL.md` frontmatter.

The instance config's `works` list is a Worker allowlist: only listed definition IDs appear in the Router's choices, API and console, and are executed. An empty or missing list enables no workers. `backend/config.example.yaml` lists all 10 built-in Workers by default; remove entries to disable roles. Restart the process after changing it.

The execution backend is selected with `agent_type`: `pizza` (default) or `pi` (embedded Pi Agent SDK). `supervisor.agent_type` is the global default; Router and Watchdog can override it via `router.agent_type` and `watchdog.agent_type`, and a Worker definition may declare its own `agent_type` (role value → global value → `pizza`). In Pi mode, `tools` map to Pi file tools, `skills` are loaded through Pi's skill mechanism, `cli.allowShell` controls `bash`/`powershell`, and results are submitted through the structured `_submit_result` tool. The legacy `agent.engine` field is honored only when the new field is absent. Restart the process after changing the agent type.

MCP services use a global registry plus worker references: declare servers in `backend/config.yaml` under `mcpServers` with either `stdio` (local command) or `http`/`sse` (remote endpoint) transport. A worker definition references them with `mcpServers: [server-name]` and may restrict tools via `mcpTools: { server-name: [tool-name] }` (omitting a key allows all discovered tools). Tools are exposed as `mcp__<server>__<tool>` and work in both pizza and pi runtimes; a failed server is isolated and never disables native tools. Use `${ENV_VAR}` for secrets. The console shows registration and discovered tools read-only under "System Settings → MCP servers"; restart the process after editing config. Example:

```yaml
mcpServers:
  - name: filesystem
    transport:
      type: stdio
      command: npx
      args: ["-y", "@modelcontextprotocol/server-filesystem", "/workspace"]
  - name: remote-tools
    transport:
      type: http
      url: https://mcp.example.com/mcp
      headers:
        Authorization: "Bearer ${MCP_REMOTE_TOKEN}"
```

```yaml
# worker definition
mcpServers: [filesystem]
mcpTools:
  filesystem: [_read]
```

Models can be declared in the instance config: a top-level `providers` list (name / protocol / baseUrl / apiKey / models / maxTokens / contextWindow / temperature / topP / samplingParams; prefer `${ENV_VAR}` for secrets). `name` identifies the provider and the names in `models` are what other modules reference: `router` / `watchdog` / `worker` select a model with `provider` (the provider name or derived id) plus `model`; when `provider` is omitted the model name is looked up across all providers. `temperature` (0–2), `topP` (0–1) and `samplingParams` (extra request fields such as `top_k` / `repetition_penalty`) form the model sampling parameters; keys in `samplingParams` take precedence. `router.model_params`, `watchdog.model_params` and `worker.model_params` override the provider-level parameters per role (same field names); only explicitly set fields apply. On startup, only unconfigured providers and routes are written to the database; settings already made in the console are left untouched. When no Watchdog model is set it falls back to the Router model. You can keep configuring providers in the Web console under "System Settings → Models & Providers" as before. Restart the process after changing these settings.

`router.max_calls` (default 16) and `worker.max_calls` (default 40) cap model calls within a single Run; both must be positive integers, and Watchdog shares the Router budget. A worker definition (YAML under definitions) may declare `max_calls` to override the global worker budget for its own tasks; invalid values are rejected at import time. This is an internal loop-protection budget, not provider rate limiting: it does not throttle requests or resolve HTTP 429 errors (those surface as `Model rate limited (429)`). If you hit `Model call budget exceeded (N)`, narrow the task scope or raise the value and restart the process.

When the budget is exhausted, the system registers files already produced in the workspace as task artifacts and writes a terminal result: the task ends as `failed` but the completed work stays readable. "Continue this goal" calls `/api/tasks/:id/continue` to create a linked follow-up task that shares `sourceTaskId / parentTaskId / traceId` with the original. Triage only relays the request; the target worker is enforced from the original task. The new workspace receives copies of the original artifacts and its objective asks the worker to resume from them instead of starting over.

Storage defaults to SQLite at `<data_root>/state.sqlite`. To use PostgreSQL, set in the config file:

```yaml
database:
  provider: postgresql
  url: postgresql://user:password@localhost:5432/opensuperagent
```

`OPENSUPERAGENT_DB_PROVIDER` (`sqlite` / `postgresql`) and `DATABASE_URL` environment variables override these settings. Migrations run automatically at `init` / `serve` startup; provider-specific migration scripts live in `backend/prisma/{sqlite,postgresql}/migrations`. Upgrades are not backward-compatible with the old SQLite data file — run `init` again after upgrading.

Configuration and runtime data live in `~/.opensuperagent` by default. Select another configuration file with `--config <path>`.

All CLI commands, including `init`, select configuration in this order: `--config <path>` > `OPENSUPERAGENT_CONFIG` > `./config.yaml` > `~/.opensuperagent/config.yaml`. A missing explicitly selected file or a missing `--config` value causes an error. `init` creates the default config only when no config was selected or discovered.

## Develop locally

```sh
npm ci
npm run dev
```

`npm run dev` first installs dependencies for `backend` and `frontend`, then starts the backend (`127.0.0.1:7420`) and the frontend dev server (`http://localhost:5173`) concurrently. You can also run `npm run dev:backend` or `npm run dev:frontend` separately.

Checks and build: `npm run typecheck`, `npm --prefix frontend run lint`, `npm test`, `npm run build`.

Try it in your workflow, [open an issue](https://github.com/thefullgc/opensuperagent/issues), or contribute code to help turn these ideas into a useful everyday tool.

## License

[Apache License 2.0](LICENSE) · Copyright 2026 OpenSuperAgent contributors.
