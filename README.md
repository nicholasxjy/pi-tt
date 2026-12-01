# pi-tt

终端标签只显示 Pi 当前任务的摘要，例如「修改登录回调校验」。适用于 Pi 1.7 的交互式终端与支持 `setTitle` 的 RPC 宿主。

## 使用

在本仓库里单次试用，只加载这个扩展：

```sh
pi --no-extensions -e "$PWD" --name 登录修复
```

日常使用可以从本地安装，在下一次启动或 `/reload` 后生效：

```sh
pi install "$PWD"
```

如果同时使用提供终端标题功能的其他扩展，可在其配置中关闭标题写入以免互相覆盖（`pi-tt` 仍会读取工具参数里的 `displaySummary`）。

### 命令、参数与环境变量

- `/tt [on|off|zh|en|status]`：运行期开关标题更新、切换中英文文案或查看当前状态。
- `--no-tt`：启动时禁用 `pi-tt`。
- `--tt-lang <zh|en>`：启动时指定标题语言（默认 `zh`）。
- `--no-tt-summary`：关闭运行中的后台模型摘要，使用请求首行和当前步骤。
- `--tt-notify`：任务完成时发送终端原生通知（支持 Kitty OSC 99 与 Ghostty / iTerm2 / WezTerm OSC 777）。
- `PI_TT=0`：通过环境变量默认关闭。
- `PI_TT_LANG=en`：通过环境变量默认使用英文文案。
- `PI_TT_APP_TITLE`：自定义关闭扩展或退出 Pi 时恢复的基础标题前缀（默认 `π`）。
- `PI_TT_SUMMARY=0`：关闭运行中的后台模型摘要。
- `PI_TT_NOTIFY=1`：开启任务完成原生通知。

## 标题何时更新

标题只显示文字、数字和标点，词间空白统一为一个普通空格。`[[…]]` 标签、emoji、箭头和数学符号会在截取标题长度前移除。

例如处理登录问题时，标题会随当前任务更新：

| 时机 | 标签标题 |
| --- | --- |
| 收到请求「修复登录回调」 | 修复登录回调 |
| 计划项「排查令牌过期原因」进入进行中 | 排查令牌过期原因 |
| 切换到下一项「验证回调重试」 | 验证回调重试 |
| 等待确认、压缩上下文或本轮结束 | 验证回调重试 |

任务开始时先显示请求的首个有效文本行。默认在后台用当前模型为该请求生成一次短摘要；重试沿用同一次摘要。排队的请求在 Pi 实际开始处理时才切换标题。

`update_plan` 和 `TodoWrite` 的进行中条目优先显示，直到计划更新。其他情况下，步骤说明、思考段落标题或工具声明的动作摘要可以细化当前任务。只有缺少任务文字和步骤摘要时，才使用文件名或命令类别等本地回退。

扩展在 TUI 和支持标题更新的 RPC 客户端中生效。运行结束时保留最后显示的摘要；`/reload`、`/resume` 和 `/tree` 按会话分支恢复。切换到没有摘要的分支会清空标题。关闭扩展或退出 Pi 时恢复基础标题。

## 在 Rex 里使用 OSC 7501

Pi 的 `ctx.ui.setTitle()` 通过 OSC 0 更新标题。Pi 自带的 OSC 7501 上报器负责告诉终端哪些会话需要关注。扩展沿用这个上报器，两者可以同时工作。

| 执行情况 | Rex 收到的原生状态 | 可以看到的信息 |
| --- | --- | --- |
| 正在执行 | `working` | 标签显示活动指示，标题显示具体步骤 |
| 等待确认 | `blocked`，`kind=permission` | Rex 可显示确认问题，点击标签即可处理 |
| 成功结束 | `done` | 会话名和完成状态 |
| 执行失败 | `error` | 错误消息首行 |
| 用户中断 | `idle` | 活动停止，标题保留最后的任务摘要 |

在 Rex 的 **Settings → Notifications → Program Activity** 打开 **Show activity in tabs**。如果标签只显示程序和目录，在 **Settings → Terminal → Titles** 检查 **Prefer generated titles**，关闭它即可优先查看程序设置的标题。[Rex 设置说明](https://www.superlogical.com/rex/docs/reference/mac-settings)

从另一个 shell 查看指定面板的实际数据，把 `BLOCK_ID` 换成 `rex block ls --json` 返回的面板 ID：

```sh
rex block call -b BLOCK_ID title
rex block call -b BLOCK_ID program_status
```

Pi 默认先探测终端是否支持 OSC 7501。`PI_PROGRAM_STATUS=0` 可以关闭状态上报，步骤标题仍可工作。协议还支持子任务和进度百分比，适合有明确总量的操作。首版使用 Pi 的根状态记录，保留原生审批原因和失败消息。[OSC 7501 规范](https://www.superlogical.com/rex/docs/build/program-status) · [Pi 终端文档](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/terminal-setup.md#program-status)

## 测试

```sh
npm test
```
