# Changelog

版本号遵循 [SemVer](https://semver.org/lang/zh-CN/)。每个版本在 `CHANGELOG.md` 中对应一个 `## [x.y.z]` 小节，
发布工作流会把它提取为 GitHub Release 的说明。

## [0.1.0] - 2026-12-22

### Added

- 首个版本：让 DSH 的 Agent 通过官方接口把自包含任务委派给外部编程 Agent，只把最终回答带回当前会话。
- **`codex_delegate`**：调用本机已登录的 OpenAI Codex CLI 官方非交互模式 `codex exec --json`；prompt 走 stdin（不进 argv），默认 `--sandbox workspace-write`，支持 `codexCommand` / `codexModel` / `codexSandbox` 配置。
- **`muse_delegate`**：通过官方 `@muse-code/sdk`（Muse Session Protocol）启动 `muse serve`、在当前工作区开新会话并执行一轮；支持 `museApprovalMode` 配置（默认 `allowAll`，Muse host 沙箱保持开启）。
- Windows 官方 Muse 安装器兼容：自动从 `muse.cmd` 旁的 `.muse-version` 解析出原生 `muse-bin-*.exe`（SDK 默认只按 `muse.exe` 查 PATH）。
- 每次委派独立子进程/会话：支持 `AbortSignal` 取消、`timeoutSec` 超时并终止子进程、`maxResultChars` 截断；取消/超时也会清理临时文件与 Muse client。
- 配置项：`codexEnabled`、`codexCommand`、`codexModel`、`codexSandbox`、`museEnabled`、`museCommand`、`museApprovalMode`、`timeoutSec`、`maxResultChars`。
- 插件本地化元数据（`locale/zh.json`、`locale/en.json`）、原创图标 `icon.svg`、README 说明与 JSON Schema 参数校验。
- 39 条单元测试（fake Codex CLI 端到端、Muse fake SDK、二进制解析、超时/取消/截断/错误路径），typecheck 与 build 通过。
- CI 与 GitHub Release 自动创建工作流、`pnpm release` 脚本（CHANGELOG 提取、tag 校验）。
