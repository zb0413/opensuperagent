---
name: development-task-breakdown
description: 开发任务拆解：从已确认需求文档生成有序的开发任务清单，再按清单逐项实现与汇报。
---

# Development task breakdown

Apply this skill when the Task objective contains an approved requirements document (for example a "Confirmed requirements" section, or a `docs/handoff-requirements.md` file in the workspace).

1. Restate the confirmed scope in one short paragraph. Treat the approved document as the source of truth; do not renegotiate requirements or silently expand scope.
2. Before editing any code, produce an ordered breakdown and write it to `docs/development-tasks.md`. Each item must state: goal, files/modules involved, observable acceptance criteria, dependencies on other items, and risks or unknowns.
3. Implement items in dependency order. After each item, run the relevant tests and update its status in `docs/development-tasks.md` (done / blocked / skipped with reason).
4. If an item is blocked, record the blocker and continue with independent items. Never drop a requirement without an explicit note.
5. Finish with `_submit_result`: use `outcome=completed` only when every item is done or explicitly superseded. Include `docs/development-tasks.md` in `artifacts`, and summarize per-item status plus verification results in `summary`.

For objectives without an approved requirements document, follow the normal implementation flow and skip the breakdown file.