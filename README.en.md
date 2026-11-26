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

Requires **Node.js >= 22.13.0** and access to a model API.

```sh
npm install -g opensuperagent
opensuperagent init
opensuperagent serve
```

Open [http://127.0.0.1:7420](http://127.0.0.1:7420). Under **System settings → Models and Provider**, add a provider, API key, and model, then configure Router and Worker routes. Submit your first task from the console.

## Make it yours

Start with 10 Workers and 13 Skills covering development, testing, review, documentation, data analysis, and more. Add your own roles and working methods:

| Extension | Start here |
| --- | --- |
| Worker: role, tools, and model | [`backend/seed/definitions`](backend/seed/definitions) (`.yaml`/`.yml`/`.json`, YAML wins for same name) |
| Skill: reusable instructions and resources | [`backend/seed/skills`](backend/seed/skills) (`SKILL.md` frontmatter can be overridden by `skill.yaml`) |
| Instance configuration | [`backend/config.example.yaml`](backend/config.example.yaml) |

```sh
opensuperagent def import ./my-worker.yaml
opensuperagent skill import ./my-skill
```

Worker definitions support both YAML and JSON. When both formats exist with the same base name (e.g. `backend.yaml` and `backend.json`), YAML wins. On ID conflicts across files, YAML definitions are applied last and override JSON ones. A `skill.yaml`/`skill.yml` inside a skill directory overrides `name` and `description` from `SKILL.md` frontmatter.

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
