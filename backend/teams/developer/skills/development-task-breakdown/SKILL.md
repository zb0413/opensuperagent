---
name: development-task-breakdown
description: 开发任务拆解：从已确认需求文档生成有序的开发任务清单，供执行 worker 逐项实现；只做拆解，不实现代码。
---

# Development task breakdown

Apply this skill to turn a confirmed requirements document (for example a "Confirmed requirements" section, or a `docs/handoff-requirements.md` file in the workspace) into an ordered development task list. The `plan` worker only decomposes work; it never writes product code or runs tests.

1. Restate the confirmed scope in one short paragraph. Treat the approved document as the source of truth; do not renegotiate requirements or silently expand scope. If no approved document is present, decompose from the given objective and mark unknowns explicitly.
2. Before any implementation happens, produce an ordered breakdown and write it to `docs/development-tasks.md`. Each item must state: goal, files/modules involved, observable acceptance criteria, dependencies on other items, and risks or unknowns. Split items so each can be dispatched to a single execution worker (backend/frontend/qa/docs).
3. Do not edit product source files, test files or configuration, and do not run tests or commands. Only `docs/development-tasks.md` may be written.
4. Record every requirement as at least one item or explicitly mark it as out of scope with a reason. Never drop a requirement silently.
5. Finish with `_submit_result`: use `outcome=completed`, attach `docs/development-tasks.md` in `artifacts`, and summarize the ordered items, their target workers and dependencies in `summary`. Do not implement any item yourself; the team triage dispatches them to execution workers.
