# pi-tt

在终端标签上看 Pi 当前在做什么。切换会话前就能看到「修改回调校验 · 登录修复」，或发现哪个任务在等你确认。适用于 Pi 1.7 的交互式终端与支持 `setTitle` 的 RPC 宿主。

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
- `--no-tt-summary`：关闭任务结束后的后台总结标题（仅使用本地步骤/首句回退）。
- `--tt-notify`：任务完成时发送终端原生通知（支持 Kitty OSC 99 与 Ghostty / iTerm2 / WezTerm OSC 777）。
- `PI_TT=0`：通过环境变量默认关闭。
- `PI_TT_LANG=en`：通过环境变量默认使用英文文案。
- `PI_TT_APP_TITLE`：自定义空闲恢复时使用的应用前缀（默认 `π`）。
- `PI_TT_SUMMARY=0`：关闭后台完成标题总结。
- `PI_TT_NOTIFY=1`：开启任务完成原生通知。

## 标题何时更新

标题只显示文字、数字和标点，词间空白统一为一个普通空格。`[[…]]` 标签、emoji、箭头和数学符号会在截取标题长度前移除。

| 发生的事 | 标题示例 |
| --- | --- |
| 会话开始处理请求 | 执行中 · 登录修复 |
| 思考段落或工具前说明概括关键步骤 | 排查 OAuth 回调校验 · 登录修复 |
| 计划或待办工具切换当前步骤 | 补齐边界测试 · 登录修复 |
| 工具提供动作摘要 | 修改回调校验 · 登录修复 |
| 普通工具读取文件 | 检查 auth.ts · 登录修复 |
| 连续读取多个文件 | 检查文件 · 登录修复 |
| 常见 Shell 命令（构建/类型检查/Git 等） | 构建项目 · 登录修复 |
| 上下文自动或手动压缩 | 压缩上下文 · 登录修复 |
| 扩展弹窗等待输入 | 待确认 · 登录修复 |
| 整轮执行结束 | 登录修复 · 已完成 / 已中断 / 失败 |

扩展通过 `ctx.hasUI` 在 TUI 与 RPC 模式下更新标题（`print` 与 `json` 模式不写标题）。优先提取当前轮次的关键步骤语义概括（类似 Codex CLI）：流式思考中的粗体段落标题（`**...**`）、工具调用前的阶段说明（`commentary` 或调用前首句）、计划/待办工具的进行中步骤（`update_plan` / `TodoWrite`），以及工具参数里的 `displaySummary`、`display.name`、`description`。当前轮已有内容概括时，后续无摘要的普通读文件或通用命令不会把它覆盖回「运行命令」。相同标题只写一次，有摘要的父工具在执行子工具时保留其摘要；并行工具结束时优先恢复仍在运行的步骤，被拦截或参数校验失败未执行的工具不会污染标题。缺少概括时再回退到动作、文件名或常见构建/测试/类型检查/代码检查/Git 命令类别（不泄露原始命令行与敏感参数）。摘要生成无需额外模型请求。

关闭弹窗后显示当前步骤。Pi 处理完重试和排队的后续消息后才显示结束状态，并在当前会话分支中持久化保存，支持 `/reload`、`/resume` 与 `/tree` 切换分支时按分支恢复（切换到无记录的新分支时恢复基础标题，正常退出会话时恢复基础标题）。任务名取 Pi 会话名，未命名时优先取首个关键步骤，其次回退到本次用户请求/最终回复首句或项目目录名；正常完成且开启总结时会在后台用当前模型异步生成简短完成标题（可通过 `--no-tt-summary` 或 `PI_TT_SUMMARY=0` 关闭）。`已完成` 表示 Pi 正常结束这一轮。

## 在 Rex 里使用 OSC 7501

Pi 的 `ctx.ui.setTitle()` 通过 OSC 0 更新标题。Pi 自带的 OSC 7501 上报器负责告诉终端哪些会话需要关注。扩展沿用这个上报器，两者可以同时工作。

| 执行情况 | Rex 收到的原生状态 | 可以看到的信息 |
| --- | --- | --- |
| 正在执行 | `working` | 标签显示活动指示，标题显示具体步骤 |
| 等待确认 | `blocked`，`kind=permission` | Rex 可显示确认问题，点击标签即可处理 |
| 成功结束 | `done` | 会话名和完成状态 |
| 执行失败 | `error` | 错误消息首行 |
| 用户中断 | `idle` | 活动停止，标题保留「已中断」 |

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
