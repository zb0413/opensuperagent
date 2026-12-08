---
name: requirements-clarification
description: 需求澄清：明确目标、约束、验收条件及必要的缺失信息。
---

# Requirements clarification

1. Restate the desired outcome in concrete terms using the existing conversation and artifacts.
2. Identify constraints and observable acceptance criteria; separate requirements from implementation choices.
3. Resolve routine details with reversible assumptions. Ask only for information that materially changes scope or blocks progress.
4. If clarification is essential, ask one concise question with context and a small set of useful choices using the `questions` array in `_submit_result` (never only in `notice`).
5. Recommend the most appropriate available Worker for implementation or research and state why.

Deliver: a short implementation-ready brief, acceptance criteria and explicit remaining questions. Use needs_input only for a real unresolved dependency.

## Structured requirements document (requirements-analysis Worker only)

When you are the requirements-analysis Worker, write the implementation-ready brief to `docs/requirements.md` as Markdown with these sections, in order:

1. Background and goal
2. Users and scenarios
3. Functional requirements (numbered, with priority)
4. Non-functional requirements
5. Constraints and reversible assumptions
6. Acceptance criteria (observable)
7. Open questions

Then submit with `outcome: "needs_input"`, `artifacts: ["docs/requirements.md"]` and `artifactTypes: ["requirements-document"]`, plus a deferred `handoff` directive (`targetDefinition: "coding"`, `objective`, `artifactTypes: ["requirements-document"]`, `relationKind: "handoff"`). Keep `notice` short and state that the document is ready for user review and will be forwarded after confirmation; do not ask for confirmation inside the document. `needs_input` parks the task in `waiting` (shown as "Waiting for input") and the system presents the document to the user. The system only creates the coding Task after explicit approval; do not submit `completed` for a task that still needs confirmation, and do not set `autoDispatch` on the deferred handoff.

When any user choice is needed, include a `questions` array in the same result. Each item has `id`, `type` (`single`, `multi`, or `text`), `prompt`, `options` (required for `single`/`multi`), `required`, and optional `placeholder` (for `text`). The Waiting for input page renders these as radio buttons, checkboxes, and textareas. Never encode the actual question only in `notice`; the answers submitted by the user are appended to the task objective and to the downstream handoff objective before the handoff is dispatched.
