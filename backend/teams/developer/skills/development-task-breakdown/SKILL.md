---
name: development-task-breakdown
description: 开发任务拆解：从已确认需求文档生成有序的开发任务清单，供执行 worker 逐项实现；只做拆解，不实现代码。
---

# 开发任务拆解

运用本技能，将已确认的需求文档（例如"已确认需求"章节，或工作区中的 `docs/handoff-requirements.md` 文件）转化为有序的开发任务清单。`plan` worker 只做工作拆解，绝不编写产品代码或运行测试。

1. 用一段简短文字复述已确认的范围。将已批准的文档视为唯一事实来源；不得重新谈判需求，也不得暗中扩大范围。若没有已批准的文档，则基于给定目标进行拆解，并明确标注未知事项。
2. 在任何实现开始之前，产出有序的拆解清单并写入 `docs/development-tasks.md`。每一项必须写明：目标、涉及的文件/模块、可观察的验收标准、对其他任务的依赖，以及风险或未知事项。任务粒度应保证每项可分派给单个执行 worker（backend/frontend/qa/docs）。
3. 不编辑产品源码、测试文件或配置，也不运行测试或命令。仅允许写入 `docs/development-tasks.md`。
4. 每条需求至少对应一个任务项，或明确标注为范围外并说明理由。绝不悄悄丢弃任何需求。
5. 以 `_submit_result` 结束：使用 `outcome=completed`，在 `artifacts` 中附上 `docs/development-tasks.md`，并在 `summary` 中概述有序任务项、各自的目标 worker 及依赖关系。不要亲自实现任何任务项；由团队分诊将它们分派给执行 worker。
