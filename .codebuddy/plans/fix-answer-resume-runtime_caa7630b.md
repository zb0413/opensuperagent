---
name: fix-answer-resume-runtime
overview: 修复提交答案后未自动继续执行的问题：同步后端产物与最新源码，并用 API 级集成测试验证答案提交能直接驱动 Worker 续跑。
todos:
  - id: add-build-js-script
    content: 为后端新增跳过 Prisma generate 的构建脚本
    status: completed
  - id: rebuild-dist
    content: 重建后端 dist 并验证续跑逻辑存在
    status: completed
    dependencies:
      - add-build-js-script
  - id: api-resume-test
    content: 新增 API pump 自动续跑集成测试
    status: completed
    dependencies:
      - rebuild-dist
  - id: verify-fix
    content: 运行类型检查与相关测试并修复回归
    status: completed
    dependencies:
      - api-resume-test
---

## 用户需求

修复等待任务页提交答案后未继续执行的问题。提交结构化答案后，任务应自动恢复，原 Worker 应继续处理，不依赖用户再次发送消息、手动确认 handoff，或当前激活团队。

## 核心功能

- 重新同步后端源码与运行产物，使答案续跑逻辑真正生效。
- 保证答案提交后由现有 pump 自动驱动 Worker，而非只把任务改为 active。
- 覆盖跨 active team 场景，避免团队白名单阻断答案续跑。
- 增加 API 级集成测试，验证从提交答案到 Worker 实际执行的完整链路。

## Tech Stack Selection

- 后端沿用现有 Node.js + TypeScript 架构。
- 运行产物沿用 `backend/dist`，测试继续使用 `node:test` 与 `tsx`。
- 复用现有 `submitTaskAnswers`、`system trigger`、`inbox`、`pump`、`WorkerLoop.tickAll` 链路，不新增运行时机制。
- 团队定义与 skill 不作为能力来源，不修改团队配置。

## Implementation Approach

当前问题的根因是源码和运行产物不一致：`backend/src/worker/loop.ts` 已有 `hasAnswerResume`，允许带 `task-answers:` 触发器的问题答案续跑绕过 active team worker 白名单；但 `backend/dist/worker/loop.js` 仍是旧逻辑，仍按团队白名单过滤任务。因此 API 提交答案后任务被置为 active 并写入 trigger/inbox，但运行中的 WorkerLoop 不会继续处理该任务。

采用“可重复构建脚本 + 运行产物验证 + API 端到端测试”的方案：

1. 在后端增加不执行 Prisma generate 的 JS 构建脚本，只负责 TypeScript 编译并同步已生成目录，绕开 Windows 下 Prisma 引擎文件占用导致的 EPERM。
2. 用该脚本重新生成 `backend/dist`，并用静态搜索确认 `hasAnswerResume` 与 `task-answers:` 绕过逻辑已进入 `dist/worker/loop.js`。
3. 在现有 `task-answers-api.test.ts` 中补充 API 级测试：通过 `POST /api/tasks/:id/answers` 提交答案，依赖现有 `pump` 自动调用 WorkerLoop，断言产生新 run、Worker 实际执行并提交结果；同时覆盖 worker 不在 active team allowlist 的场景。
4. 权衡：不改生产运行时流程，只修复构建产物和测试盲区；`build:js` 不替代完整 `build`，仅在 Prisma generate 被本机文件占用时提供安全可重复的产物刷新路径。复杂度主要是源码编译开销，运行时无新增性能成本。

## Implementation Notes

- `npm start` 运行的是 `backend/dist`，而 `tsx --test` 读取 `backend/src`；源码测试通过不代表运行产物已更新。
- `npm --prefix backend run build` 在本机两次因 Prisma 引擎 rename 失败；不要在修复计划中依赖该命令刷新产物。
- 重新生成 `backend/dist` 后必须提示用户重启后端进程，否则运行中的 Node 进程仍使用旧代码。
- 不修改 team 定义、skill 或 prompt 来绕过问题，保持核心层能力团队无关。
- 日志与测试断言不要输出答案正文，只断言状态、run、结果标记或计数。
- 保留现有 `answers.submitted` 事件语义和 `trigger externalId` 去重机制，避免重复提交导致重复续跑。

## Architecture Design

现有链路保持不变：

- 答案 API：`api/server.ts` 调用 `app.submitTaskAnswers`，随后 `void app.pump()`。
- 答案落库：`app.ts` + `tasks.ts` 保存答案并原子切换任务为 active，同时创建 `system trigger` 与 `inbox` 项。
- 自动续跑：`app.pump()` 调用 `workerLoop.tickAll()`。
- 团队无关：`workerLoop` 识别 `task-answers:<taskId>:` 触发器后绕过 active team allowlist。
- 本次修复不新增架构层，只保证源码、产物、测试三者一致。

## Directory Structure

```
d:/my_git/opensuperagent/
├── backend/
│   ├── package.json
│   │   # [MODIFY] 新增 build:js 脚本：仅执行 tsc 编译并同步 src/generated 到 dist/generated，跳过本机易失败的 Prisma generate。
│   ├── dist/
│   │   # [REGENERATED] 重新生成后端运行产物，重点确认 dist/worker/loop.js 包含 hasAnswerResume 与 task-answers: 绕过逻辑，dist/tasks/questions.js 包含最新规范化逻辑。
│   └── test/
│       └── task-answers-api.test.ts
│           # [MODIFY] 新增 API 提交答案后由 pump 自动驱动 Worker 的集成测试；覆盖 active team 不含目标 worker 时仍能续跑；断言新 run 或 completed 结果。
```

## Verification

- 静态验证：`backend/dist/worker/loop.js` 中可搜索到 `hasAnswerResume` 与 `task-answers:`。
- 类型检查：运行 `npm --prefix backend run typecheck`。
- 定向测试：运行 `npx tsx --test test/task-answers-api.test.ts test/worker-result.test.ts test/task-questions.test.ts`。
- 若测试暴露真实运行时逻辑缺陷，再小幅修改 `backend/src`，并通过 `build:js` 重新生成 `dist`。