# Changelog

## [0.1.0]

- Implement the extension in strict, erasable TypeScript (`extension.ts`) with zero runtime dependencies and native Node/Pi loading.
- Show Pi's active step, confirmation prompt state, context compaction, and final settled outcome (`已完成` / `已中断` / `失败`, or English equivalents) in the terminal title via `ctx.ui.setTitle()`.
- Support both interactive TUI and RPC hosts via `ctx.hasUI` gating while remaining silent in `print` and `json` modes.
- Track concurrent tool calls, revert blocked/invalid calls, and upgrade unnamed session labels to the first substantive step.
- Add `/tt` command (`on`, `off`, `zh`, `en`, `status`), `--no-tt` / `--tt-lang` CLI flags, and `PI_TT` / `PI_TT_LANG` / `PI_TT_APP_TITLE` environment variables.
- Restore the base terminal title on exit (`session_shutdown` with `reason: "quit"`) and clear stale settled results on `/tree` navigation.
