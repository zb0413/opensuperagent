# E2E 测试点清单：定时任务与 AI Chat

测试方式：Playwright Test + 扩展 `fixtures.ts` 的 mock API（内存状态机），不启动真实后端、不依赖数据库、不修改生产代码。页面语言固定为英文（fixture 写入 `localStorage["opensuperagent.language"]="en"`）。

## 1. 定时任务创建与规则校验

| 编号 | 场景 | 前置 | 操作 | 预期 |
| --- | --- | --- | --- | --- |
| 1.1 | 新建入口与表单默认值 | 进入 `#schedules` | 点击 `New scheduled task` | 弹窗标题 `New scheduled task`；字段 `Name`、`Task description`、`Time zone` 可见；`Rule mode` 默认 `Form`，`Repeat` 默认 `Daily`，`Time of day` 默认 `09:00` |
| 1.2 | 必填校验 | 打开新建弹窗 | 留空名称与描述，点击 `Save schedule` | 不发出 POST `/api/schedules`；出现 `Name and task description are required.` 提示 |
| 1.3 | 创建 Daily 规则 | 填写名称、描述，时区 `UTC` | 设置 `Time of day`=06:30，保存 | POST `/api/schedules` 载荷含 `{name, prompt, rule:{mode:"form", timeZone, form:{kind:"daily", atTime:"06:30"}}}`；toast `Scheduled task created`；新行出现在列表 |
| 1.4 | Weekly 规则与星期选择 | 新建弹窗 | 切换 `Repeat` 到 `Weekly`，点选 Tue/Thu | 星期按钮仅 Tue/Thu 为选中态；创建载荷 `form.kind="weekly"` 且 `weekdays=[2,4]` |
| 1.5 | Interval 规则 | 新建弹窗 | 切换 `Every N minutes`，分钟填 20 | 出现 `Minutes between runs (1–59)`；载荷 `form.kind="interval"`、`everyMinutes=20`，不含 `atTime`/`weekdays` |
| 1.6 | Cron 规则与下次运行预览 | 新建弹窗 | 切到 `Cron`，填入 5 段表达式 | 默认表达式 `*/15 * * * *`；POST `/api/schedules/preview` 携带 `{rule}`；`.preview-list` 展示 5 个 `<time>`；创建载荷 `rule.mode="cron"` 且含 `cron` |
| 1.7 | 编辑回填 | 列表已有任务 | 点击该行 `Edit` | 弹窗标题 `Edit scheduled task`，名称/描述/规则回填；保存发出 PUT `/api/schedules/:id` 且 toast `Scheduled task updated` |

## 2. 列表、搜索与启停

| 编号 | 场景 | 前置 | 操作 | 预期 |
| --- | --- | --- | --- | --- |
| 2.1 | 列表与统计渲染 | 进入 `#schedules` | 等待接口返回 | 标题 `Run work on your schedule.`；`.stats-strip` 展示 `Active schedules`、`Planned today`、`Succeeded today`、`Next run`；`.schedule-table` 展示任务名、摘要、下次运行、状态 |
| 2.2 | 搜索与过滤 | 列表有多条数据 | 搜索关键字；切换 `Filter by status`、`Filter by rule type` | 行按名称/描述与状态/规则过滤；无结果时显示 `No matching schedules` |
| 2.3 | 启停开关 | 列表有启用任务 | 点击 `aria-label="Toggle {name}"` 的 switch | `aria-checked` 变化；POST `/api/schedules/:id/enable` 载荷 `{enabled:false}`；再次打开仍为停用状态 |
| 2.4 | 删除 | 列表有任务 | 点击 `Delete` 并接受 confirm | DELETE `/api/schedules/:id`；行消失；toast `Scheduled task deleted` |
| 2.5 | Run now 手动触发 | 列表有启用任务 | 点击 `Run now` | POST `/api/schedules/:id/run` 返回 `{occurrenceId, scheduledAt, triggerId}`；toast `Task triggered`；日历出现该次运行 |

## 3. 下发执行关键节点

| 编号 | 场景 | 前置 | 操作 | 预期 |
| --- | --- | --- | --- | --- |
| 3.1 | 到点派发与状态流转 | mock 状态机将计划 occurrence 置为 `pending` | 模拟到点/触发，随后轮询日历 | 状态按 `Scheduled(pending)` → `Running(running)` 流转；页面轮询（10s）后时间线徽标更新 |
| 3.2 | 幂等/不重复下发 | 同一 `scheduleId + scheduledAt` 已存在 occurrence | 重复触发同一时间点 | mock 不新增重复 occurrence；日历中同一时间点只有一条记录；返回同一 occurrenceId |
| 3.3 | trigger 与任务关联 | 运行已派发并绑定任务 | 点击日历项 `Open task` | 任务详情显示对应目标；任务 flow 的 trigger id 与 run 响应 `triggerId` 一致 |
| 3.4 | 异常分支 | mock occurrence `error` 非空 / 无 `taskId` | 打开日历 | 失败项展示 `Failed` 与错误文案；未启动项展示 `Not started` |

## 4. 执行结果展示与保留

| 编号 | 场景 | 前置 | 操作 | 预期 |
| --- | --- | --- | --- | --- |
| 4.1 | Day 时间线状态 | 日历有多条 occurrence | 进入 `#calendar`，保持 Day 视图 | `.calendar-item` 的状态徽标分别显示 `Succeeded`、`Failed`、`Skipped`、`Scheduled`、`Running`；错误文案可见 |
| 4.2 | Week 视图统计 | 同上 | 切换到 `Week` | 周视图按天展示 success/failed/planned 计数；切回 Day 恢复时间线 |
| 4.3 | 刷新后结果仍在 | occurrence 已完成（success/failed） | `page.reload()` 后重新请求 `/api/calendar` | 状态与错误信息与刷新前一致，结果未被重置为 pending |
| 4.4 | 统计联动 | 当日存在成功/失败运行 | 返回 `#schedules` | `Succeeded today` 统计显示 success/failed/planned 计数 |

## 5. AI Chat 新建会话与切换

| 编号 | 场景 | 前置 | 操作 | 预期 |
| --- | --- | --- | --- | --- |
| 5.1 | 页面进入与会话列表 | 进入 `#aichat` | 页面加载 | 标题 `AI conversations`；`New conversation` 按钮；`.aichat-session` 列表来自 `/api/overview` 的任务 |
| 5.2 | 新建会话 | 点击 `New conversation` | 在 `aria-label="Send"` 的输入框填写目标并提交 | POST `/api/tasks` 载荷 `{text}`；mock 按返回 `trigger.id` 动态追加任务（否则 `waitForTask` 超时）；新会话自动选中，标题为目标文本，toast `Conversation created`，时间线出现 `You` 消息 |
| 5.3 | 切换会话 | 至少两个会话 | 点击另一个 `.aichat-session` | 发出 GET `/api/tasks/:id/flow`；`.selected` 转移到被点会话；线程标题与消息时间线切换到对应 flow |
| 5.4 | 会话搜索 | 至少两个会话 | 在 `Search conversations` 输入关键字 | 列表仅保留匹配会话 |
| 5.5 | 会话内发送消息 | 已有会话被选中 | 填写输入框并提交 | POST `/api/tasks/:id/messages` 载荷 `{text, steer:false}`；toast `Message sent`；时间线出现新消息 |

## 6. 记忆管理导航与 CRUD

| 编号 | 场景 | 前置 | 操作 | 预期 |
| --- | --- | --- | --- | --- |
| 6.1 | 导航入口与列表 | 进入 `#overview` | 点击侧边栏 `Memory` | 跳转到 `#memory`；标题 `Remember what matters.`；`.memory-table` 展示种子记忆；`.memory-stats` 有三张统计卡 |
| 6.2 | 搜索与空状态 | 列表已有数据 | 搜索 `eu-west`；再搜索无匹配关键字 | 仅保留 `Deploy target`；无结果显示 `No matching memories` |
| 6.3 | 新建与必填校验 | 打开 `New memory` 弹窗 | 先留空 key 保存；再填写 key/title/content/importance 保存 | 不发出 POST；toast `Key is required.`；有效提交 POST `/api/memories` 载荷 `{key,title,content,importance}`；toast `Memory created`；新行出现 |
| 6.4 | 编辑回填 | 列表已有记忆 | 点击目标行 `Edit memory` | 表单回填 key/title/content/importance；PUT `/api/memories/:id` 载荷完整；toast `Memory updated`；标题更新 |
| 6.5 | 删除确认 | 列表已有记忆 | 点击 `Delete memory` 并接受 confirm | DELETE `/api/memories/:id`；toast `Memory deleted`；行消失 |

## 7. MCP 配置页与系统自检

| 编号 | 场景 | 前置 | 操作 | 预期 |
| --- | --- | --- | --- | --- |
| 7.1 | MCP 导航与概览 | 进入 `#overview` | 点击侧边栏 `MCP` | 跳转到 `#mcp`；标题 `MCP configuration.`；`.mcp-stats` 展示服务数、已连接数、方法数 |
| 7.2 | 服务与方法展示 | 页面加载 | 查看 `.mcp-server-card` 与 `.mcp-tool-item` | 展示传输方式、命令、状态；方法显示 `mcp__<server>__<tool>` 名称、参数签名与说明 |
| 7.3 | 输入参数结构 | 方法列表已有数据 | 点击 `.mcp-tool-schema summary` | 展开 `pre` 展示完整 JSON Schema |
| 7.4 | 自检包含 MCP | 进入 `#system` | 点击 `Run self-check` | `.self-check-list` 出现 `MCP · <server>` 条目，状态与发现的工具数来自 `/api/system/self-check` |
