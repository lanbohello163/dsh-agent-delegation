# Changelog

版本号遵循 [SemVer](https://semver.org/lang/zh-CN/)。每个版本在 `CHANGELOG.md` 中对应一个 `## [x.y.z]` 小节，
发布工作流会把它提取为 GitHub Release 的说明。

## [0.3.5] - 2026-12-24

### Fixed — DSH 0.4 compatibility
- **支持 DSH `0.4.0-alpha.1`**：`engines.dsh` 由 `^0.3.0-rc.2` 放宽为 `^0.3.0-rc.2 || ^0.4.0-alpha.1`，peer 依赖范围同步放宽。此前旧范围不匹配 0.4，DSH 升级后会跳过整个 bundle：**Agent 会话** 入口、`codex_delegate` 与 `muse_delegate` 都会消失（插件页仍显示已启用）。
- **适配 DSH 0.4 workspace 存储域 v3**：默认工作区解析不再依赖已移除的 `Workspace.path`，改为 `workspaceRegistry.environments.mainDirectory(workspace.defaultEnvironmentId)`；没有可用工作区时再回退 `workingDirectory.defaultDirectory` / 进程 cwd。
- 默认工作区解析顺序：页面保存的目录 → `defaultWorkspace` → 已登记工作区列表第一项（0.4 由 environment 解析）→ `workingDirectory.defaultDirectory` → 进程 cwd。
- 新增 `tests/chat-providers.test.ts` 覆盖 0.4 环境目录解析与回退；测试 84 条通过。
- 修正 tests/muse-run.test.ts 中两个 Windows 专用的 `muse.cmd` 解析用例在 Linux CI 上误跑导致失败的问题（改用 `it.runIf(process.platform === 'win32')`）；首次把本仓库推上 GitHub 后由 CI 暴露。

## [0.3.4] - 2026-12-22

### Changed

- **工作区改在新建会话时选择**：点「新对话」或菜单里的「与 Codex / Muse 新对话」会打开 **新建会话** 对话框，确认 Agent 与 **工作区目录** 后点「开始会话」才会创建会话。同 Agent 默认带出当前工作区；切到别的 Agent 时留空 = 用该 Agent 上次保存或默认工作区。确认后先保存工作区（`saveSettings`）再建新会话（`newThread`），目录会被该 Agent 记住。
- **设置菜单不再改工作区**：右上角「设置」只保留模型、推理强度、审批模式/策略、沙箱；避免「改设置把当前会话清空」的歧义。工作区仍显示在侧栏「📁 目录名」。
- 从 Agent A 的对话框直接新建 Agent B 会话：切换到 B、在 B 页面自动保存填写的目录并 `newThread`；如果 B 还在运行则等空闲后再执行。
- 新增/更新测试：新建会话对话框默认值、修改工作区后先 saveSettings 再 newThread、设置弹窗不再出现工作区、跨 Agent 新建流程；客户端 10 条、总计 76 条。

## [0.3.3] - 2026-12-22

### Fixed

- **默认工作区更明确、可配置**：配置项 `codexWorkspace` 改名为通用的 `defaultWorkspace`（Codex 与 Muse 页面共用）。默认解析顺序：页面里保存的工作区 → `defaultWorkspace` 配置 → DSH 当前 `workingDirectory` → DSH `workspaceRegistry.list()` 第一个（最新）工作区 → 进程 cwd。
- 之前显示 `D:\projects\2.28` 是因为没有显式设置时取了 DSH 工作区列表的最新项（`2.28` 在 2026-12-22 01:45 UTC 创建/更新，排第一），并非写死。文档补充了这条解析顺序与指定方式。
- Muse 页面此前没有读取插件级默认工作区，现在同样使用 `defaultWorkspace`。

## [0.3.2] - 2026-12-22

### Changed

- **Agent 切换改为下拉框**：侧栏中的 Codex / Muse 横向标签换成一行「Agent」下拉选择器（+ 顶部窄窗口下拉），接入更多 Agent 时不会挤占侧栏宽度；「新对话」菜单的行高受限并可滚动（`max-height: min(60vh, 340px)`），Agent 较多时自动出现滚动条。
- 侧栏布局顺序：品牌/新对话 → Agent 下拉 → 工作区 → 会话列表 → 页脚；当前 Agent 仍显示在会话标题旁的小标签。
- 测试更新：统一入口测试改为通过「切换 Agent」下拉切换 Codex/Muse；75 条仍全部通过。

## [0.3.1] - 2026-12-22

### Changed

- **合并为单一入口「Agent 会话」**：左侧边栏不再分别列出 Codex / Muse，只保留一个 **Agent 会话** 入口；页面侧栏顶部用 **Codex / Muse** 标签切换 Agent，并记住上次选择。
- 「新对话」改为菜单：可直接选「与 Codex 新对话」或「与 Muse 新对话」，不必先切标签；当前 Agent 的会话列表、模型/推理强度、审批选项和设置菜单随标签切换。
- 客户端 provider 配置改为 `CHAT_CONFIGS` 注册表、宿主改为 `CHAT_PROVIDERS` 注册表（`src/chat-providers.ts`）；新增一个 Agent 只需增加配置 + 服务/路由描述，入口、标签、新建菜单、共享路由守卫和 DSH 认证自动复用。
- 宿主侧重复的 Codex/Muse 服务创建与工作区解析合并为 `registerChatProviders` / `resolveDshWorkspace`；旧 `codex-chat` / `muse-chat` 两个主面板与侧边栏注册被替换为 `agent-chat`。
- 测试：75 条（新增 1 条统一入口交互测试：切换 Codex/Muse、新建菜单、从 Muse 直接新建 Codex 会话并触发 `newThread`）。`CodexChatPage` / `MuseChatPage` 仍作为组件导出供单独渲染与测试。

## [0.3.0] - 2026-12-22

### Added

- **Muse 会话页面**（左侧边栏 **Muse** 入口 + 主面板）：与 Codex 页面同款的聊天界面，Host 使用官方 `@muse-code/sdk`（Muse Session Protocol）驱动一个长期存活的 `muse serve --trust-workspace` 子进程。
- **多轮与历史**：同一 Muse session 内连续对话；左侧列出当前工作区的 Muse 会话（`listSessions`），可 `resumeSession` 恢复历史；「新对话」创建新 session；最后 session 与设置持久化到 `~/.dsh/agent-delegation-muse.json`，重载后恢复。
- **流式渲染**：消费 `sendUserTurn` 返回的 `turn.items()`（完整 item revision）与 `turn.deltas()`（逐字 delta），显示回答、思考摘要、工具调用（`toolCall`/`userShell` → 命令卡片 + 输出 + 退出码）和其他 Muse 事件；支持 `turn.interrupt()` 停止。
- **审批**：通过 `session.onApproval` 拦截 Muse 审批请求，在输入框上方显示工具名/参数/原因，按钮直接来自 `availableChoices`（如「允许一次 / 本会话允许 / 拒绝」），仅页面用户可选择；将用户选择的 `choiceId` 提交给 SDK。
- **订阅额度**：`client.readUsage()` 映射为顶部额度条（tier、窗口/每周已用百分比与重置倒计时）及上下文 token 用量；未登录或读取失败时显示明确提示（`muse login`）。
- **模型与推理强度**：来自 `client.listModels()`；模型选择（`setModel`，带 providerId/profileId）与 `setReasoningEffort`；每个会话发送前应用当前审批模式（`setApprovalMode`）。
- **设置菜单**：工作区、模型、推理强度、Muse 审批模式（`onRequest` / `promptUnmatched` / `allowAll` / `denyUnmatched`）；Muse 页面不显示 Codex 的沙箱选项（Muse 始终使用 `--trust-workspace`，其 host sandbox 保持开启）。工作区切换会刷新会话列表。
- 通用化聊天客户端与 HTTP 路由：Codex 和 Muse 两个页面共用同一套 UI 组件/路由实现（`/plugins/dsh-agent-delegation/muse/state|events|action`），共用 loopback/同源/自定义头守卫与默认 DSH 认证。
- 测试增至 74 条：新增 9 条 Muse 会话服务测试（fake `MuseClient`，覆盖流式、reasoning、审批、多轮、新/选会话、设置、持久化、usage 错误）+ 1 条 Muse 客户端渲染测试。真实 `muse serve` 实测：未登录时 ensureReady 成功、会话启动并返回 `not logged in` 失败（现在带 `muse login` 提示）；登录后的真实回合需用户先执行 `muse login`。

### Changed

- 客户端页面由 Codex 专用重构为 provider 配置驱动（`CODEX_CONFIG` / `MUSE_CONFIG`）：通用品牌、欢迎文案、审批选项与沙箱菜单；侧边栏同时提供 **Codex** 与 **Muse** 两个入口。

## [0.2.0] - 2026-12-22

### Added

- **Codex 会话页面**（左侧边栏 **Codex** 入口 + 主面板）：基于官方 `codex app-server` JSON-RPC 协议（与 Orca 的 Codex Chat 模式同款），启动一个长期存活的 `codex app-server` 子进程。
- **多轮对话**：同一 thread 内连续发送；左侧列出当前工作区最近 thread，可切换/恢复；`新对话` 清空后创建新 thread；最后 thread 与设置持久化到 `~/.dsh/agent-delegation-codex.json`，插件重载/刷新后自动恢复。
- **流式渲染**：`item/agentMessage/delta` 逐字显示；思考摘要（`item/reasoning/*` 可折叠）；命令执行、实时输出与退出码；文件改动与 diff；MCP/工具调用；`turn/plan/updated` 计划清单。
- **审批卡片**：拦截 `item/commandExecution/requestApproval` 与 `item/fileChange/requestApproval`，在输入框上方显示命令/原因/工作目录；按 Codex 的 `availableDecisions` 生成「允许一次 / 本会话始终允许 / 拒绝 / 取消本回合」按钮；审批只能由页面用户点击，Agent 工具无法批准。
- **订阅额度**：`account/read` + `account/rateLimits/read` 和 `account/rateLimits/updated` 实时刷新账号、Plus 套餐、5 小时/每周窗口已用百分比和重置倒计时；顶部同时显示上下文 token 用量。
- **模型与推理强度**：模型下拉来自 `model/list`（本机账号可用模型），按模型提供支持的 reasoning effort；每次 `turn/start` 传 `model` / `effort`。
- **设置菜单**：工作区目录、模型、推理强度、审批策略（`on-request` / `untrusted` / `never`）、沙箱模式（`workspace-write` / `read-only` / `danger-full-access`）；设置持久化，工作区切换会刷新对话列表，其余从下一回合生效；支持「刷新」与「停止」。
- **HTTP 路由**：`/plugins/dsh-agent-delegation/state`、`/events`（SSE）、`/action`（POST）；仅 loopback、同源检查、POST 需要 `x-dsh-agent-delegation: 1` 自定义头；plugin unload 时释放 SSE 与子进程。
- 新增 `codexWorkspace`、`codexApprovalPolicy` 配置项；`codexModel` 同时作为 Codex 页面默认模型。
- 客户端使用 React 自行构建（无额外 Client 包依赖），桌面端与窄窗口（<760px 隐藏侧栏，提供顶部对话切换/新对话）可用。
- 测试：63 条（新增 11 条 Codex 会话服务测试、5 条 HTTP 路由测试、6 条客户端 jsdom 交互测试）；真实 `codex app-server` 实机验证：账号 Plus、额度、9 个模型、thread/turn 流式回答、命令审批 → 接受、`muse_delegate` 不受影响。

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
