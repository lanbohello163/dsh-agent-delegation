# dsh-agent-delegation

让 **DeepSeek Harness (DSH)** 里直接使用外部编程 Agent。左侧边栏只有一个 **Agent 会话** 入口，里面通过下拉切换和创建 **Codex**、**Muse**（以及后续更多 Agent）的完整会话（多轮、流式、审批、订阅额度、模型选择、设置菜单），另有 `codex_delegate` / `muse_delegate` 两个一次性委派工具：

| 工具 | 后端 | 官方接口 |
|---|---|---|
| `codex_delegate` | OpenAI Codex CLI | `codex exec` 非交互模式（`--json`） |
| `muse_delegate` | Meta Muse Code | `@muse-code/sdk`（Muse Session Protocol，`muse serve`） |

> 这是第三方社区插件，不是 DeepSeek、OpenAI 或 Meta 官方发布的插件。它只调用各家**官方 CLI / SDK**，并使用你本机已有的登录态。

## 一个入口：Agent 会话（0.3.1 起；0.3.2 起 Agent 选择改为下拉）

左侧边栏只有一个 **Agent 会话** 入口（不再分别出现 Codex / Muse 两个入口）。打开后：

- 侧栏顶部是一行 **Agent** 下拉选择器（当前 **Codex** / **Muse**，以后接入的 Agent 也会出现在这里，不会因为数量变多挤占侧栏），记住上次选择的 Agent。
- **新对话** 按钮打开可滚动菜单，可以直接选「与 Codex 新对话」或「与 Muse 新对话」；选中后弹出 **新建会话** 对话框，在里面确认 Agent 和 **工作区目录**，点「开始会话」才会创建新会话。
- 当前选中的 Agent 决定会话列表、模型/强度下拉、审批选项和设置菜单；每个 Agent 各自保留当前会话、设置与历史。
- 扩展方式：客户端 `CHAT_CONFIGS` 与宿主 `CHAT_PROVIDERS` 都是注册表。新增一个 Agent 只需加一个页面配置、一个 Host 服务和对应路由描述，入口、Agent 下拉、新建菜单、共享路由守卫和认证都会自动复用。

## Codex 会话页面（0.2.0 新增）

安装并在 profile 中启用后，打开左侧边栏的 **Agent 会话**，在 Agent 下拉选择 **Codex**（默认）就是一个类似 Orca 的 Codex 聊天页面：

- **一直聊**：每个对话是一个 Codex thread，可以连续发多轮；页面左侧列出当前工作区最近的 Codex 对话，点一下即可恢复（`thread/resume`）。当前对话和设置会保存到 `~/.dsh/agent-delegation-codex.json`，插件重载/刷新页面后会恢复上次对话。
- **流式过程**：直接渲染 `codex app-server` 推送的事件——回答文字逐字出现，思考摘要（可折叠）、命令与实时输出、文件改动与 diff、工具调用、计划清单（plan）都会按 Codex 的真实事件流显示。
- **审批**：当 Codex 请求执行命令或写工作区外的文件时，页面底部会弹出审批卡片，由**你本人**选择「允许一次 / 本会话始终允许 / 拒绝 / 取消本回合」；插件没有让 Agent 自动批准的入口。审批选项来自 Codex 返回的 `availableDecisions`。
- **订阅额度**：顶部显示账号（ChatGPT 类型、邮箱、Plus 套餐）、5 小时窗口和每周窗口的已用百分比、重置倒计时；额度随 `account/rateLimits/updated` 事件实时刷新。API Key 账号会显示为无订阅额度条。
- **指定模型**：顶部下拉框的模型列表来自 Codex 的 `model/list`（本机账号当前可用模型）；选择模型后，推理强度（reasoning effort）下拉框按该模型支持的值更新。模型和强度随每次 `turn/start` 传入。
- **新建会话时选工作区**：点「新对话」/「与 X 新对话」会弹出 **新建会话** 对话框，可选择 Agent、填写工作区目录（绝对路径）后开始；同 Agent 默认带出当前工作区，切到别的 Agent 留空则用后者上次保存/默认工作区。确认后先保存工作区再创建新会话；这个 Agent 会记住该目录。不填或不变则沿用当前工作区。
- **设置菜单**：右上角「设置」里可以修改并持久化：模型、推理强度、审批策略（`on-request` / `untrusted` / `never`）和沙箱模式（`workspace-write` / `read-only` / `danger-full-access`）；这些从下一回合开始生效。工作区不在这里改，而在新建会话时选择。
- **停止/取消**：运行中点击「停止」会调用 `turn/interrupt`。

实现上，它启动 **一个长期存活的官方 `codex app-server` 子进程**（stdio JSON-RPC 2.0），这与 Orca 的 Codex Chat 模式使用的是同一套官方协议（`initialize` / `thread/start` / `turn/start` / `turn/interrupt` / `model/list` / `account/rateLimits/read` 等）。它沿用你本机的 `~/.codex` 登录和配置，不复制 token、不操作浏览器、不使用私有 API。

## Muse 会话页面（0.3.0 新增）

在 **Agent 会话** 页面的 Agent 下拉切到 **Muse**。页面与 Codex 页面共用同一套界面，底层换成官方 **`@muse-code/sdk`（Muse Session Protocol）** 驱动一个长期存活的 `muse serve --trust-workspace` 子进程：

- **一直聊**：同一 Muse session 内连续多轮；左侧列出当前工作区的 Muse 会话（`listSessions`），点击恢复（`resumeSession`）；「新对话」创建新 session；最后 session 与设置保存到 `~/.dsh/agent-delegation-muse.json`。
- **流式过程**：消费 `sendUserTurn()` 的 `turn.items()` 与 `turn.deltas()`，逐字显示回答、思考摘要、工具调用（`toolCall` / `userShell` → 命令卡片 + 输出 + 退出码）和其他 Muse 事件。
- **审批**：注册 `session.onApproval`；Muse 请求工具审批时，在输入框上方显示工具名、参数与原因，按钮直接来自 Muse 的 `availableChoices`（如「允许一次 / 本会话允许 / 拒绝」）。由**你本人**点击，插件把所选 `choiceId` 提交给 SDK；没有 Agent 自动批准的通道。
- **订阅额度**：`client.readUsage()` 显示 Muse tier、窗口 / 每周已用百分比与重置倒计时，以及上下文 token 用量。未登录或读取失败时会提示先运行 `muse login`。
- **模型与推理强度**：模型来自 `client.listModels()`；选择后通过 `setModel`（带 `providerId` / `profileId`）和 `setReasoningEffort` 应用到会话；模型选择器与推理强度下拉框在顶部。
- **新建会话时选工作区**：与 Codex 相同，「新对话」→ 新建会话对话框里选择工作区；同 Agent 默认带出当前工作区，切到 Muse 时留空使用 Muse 上次保存/默认工作区。
- **设置菜单**：模型、推理强度、Muse 审批模式（`onRequest` / `promptUnmatched` / `allowAll` / `denyUnmatched`）。Muse 没有 Codex 的沙箱三档，因此不显示沙箱项（始终 `--trust-workspace`，Muse host sandbox 保持开启）。
- **停止**：运行中点击「停止」调用 `turn.interrupt()`。

> Muse 页面需要先完成一次 `muse login`（Meta 账号浏览器确认）。未登录时页面仍能打开并读到本机历史会话，但发送会失败并提示 `muse login`；额度为空。

## 它做什么

- 除了 Codex 与 Muse 会话页面，还给 DSH 的模型新增两个工具：`codex_delegate`、`muse_delegate`，用于一次性、自包含的委派任务。
- 每次调用都会在**调用者当前工作区**新起一个隔离的外部 Agent 会话，只把最终回答（或安全的失败诊断）返回给 DSH。
- **一次性**：不能追问、续聊或恢复外部会话，也不共享当前 DSH 对话历史——`prompt` 必须自包含（背景、路径、验收标准）。
- 支持 `AbortSignal` 取消和超时：DSH 中取消工具调用或超时会终止外部子进程。

## 为什么这样调用（以及"别封号"）

- **只用官方方式**：Codex 会话用官方 `codex app-server` 协议；`codex_delegate` 用 `codex exec --json`；Muse 用官方 `@muse-code/sdk` 驱动 `muse serve`。不接管浏览器、不读取/复制登录 token、不逆向私有 API、不做浏览器自动化。
- **使用你自己的登录态**：Codex 沿用 `~/.codex` 的登录和配置；Muse 沿用本机 `muse` 的登录（`muse login`）。插件不保存任何账号凭据。
- **不绕过产品的安全设置**：Codex 默认 `--sandbox workspace-write`（可在设置里改 `read-only`）；Muse 的 host sandbox 默认开启，`museApprovalMode` 只控制逐工具的人工确认（见下方配置）。没有"多账号轮换 / 并发刷量"之类的行为；正常使用即可。
- 需要遵守各产品自己的使用条款；插件不改变它们的计费、额度或账号策略。

## 前置条件

### Codex CLI

```powershell
codex --version     # 已安装
codex login         # 已登录（沿用本机 Codex 登录）
```

插件通过 `where codex` 找到 `codex.cmd` 后，会直接用 Node 启动同目录 `node_modules/@openai/codex/bin/codex.js`，不经过 shell 注入。

### Muse Code CLI

> **注意**：浏览器里的「Muse from Meta」扩展 / 桌面应用和 **Muse Code CLI（`muse`）** 是两个产品。本插件用的是 **Muse Code**（有 `muse exec` / `muse serve` 的终端编程 Agent），只装了浏览器版 Muse 是不够的。

官方安装（Windows PowerShell）：

```powershell
irm https://dev.meta.ai/install.ps1 | iex
```

macOS / Linux：

```bash
curl -fsSL https://dev.meta.ai/install.sh | bash
```

安装后新开一个终端：

```powershell
muse --version      # Muse Code 1.5.1 ...
muse login          # 浏览器里确认一个 code，完成 Meta 账号登录
```

官方 Windows 安装器安装在 `%LOCALAPPDATA%\Programs\muse`，提供 `muse.cmd` 和版本化的原生二进制 `muse-bin-<version>.exe`。`@muse-code/sdk` 自己只按 `muse.exe` 查 PATH；插件会自动读取同目录 `.muse-version` 并解析到原生 `muse-bin-*.exe`，所以** `museCommand` 留空即可**（如果自动解析不灵，可在设置里直接填原生 exe 的完整路径）。

## 安装插件

在 DSH Desktop 的 **插件** 页选择 **添加插件**，选本目录（`D:\projects\dsh-agent-delegation`）；或使用 DSH CLI：

```powershell
dsh plugin --profile desktop add D:\projects\dsh-agent-delegation
```

本地安装会把该目录链接进 profile。启用后新增工具从下一轮模型请求开始可用。修改源码后执行 `pnpm build`，再在插件页重新启用一次即可重载（无需重启）。

## 配置

在 DSH **插件 → Agent delegation** 中配置。所有字段均可省略：

| 字段 | 默认 | 说明 |
|---|---|---|
| `codexEnabled` | `true` | 是否启用 Codex 页面与 `codex_delegate` |
| `codexCommand` | 空 | `codex` 可执行文件 / `.cmd` / `.js` 路径；空 = 使用 PATH 中的 `codex` |
| `codexModel` | 空 | Codex 页面默认模型（也作为 `codex_delegate --model`）；空 = Codex 自身默认 |
| `codexSandbox` | `workspace-write` | 新 Codex 对话默认沙箱，也传给 `codex exec --sandbox`：`read-only` / `workspace-write` / `danger-full-access` |
| `defaultWorkspace` | 空 | Codex 与 Muse 页面共用的默认工作区；空 = 按下方顺序自动选择。新建会话对话框里选择的工作区会覆盖它并被该 Agent 记住 |
| `codexApprovalPolicy` | `on-request` | Codex 页面新对话的默认审批策略：`on-request` / `untrusted` / `never` |
| `museEnabled` | `true` | 是否启用 Muse 页面与 `muse_delegate` |
| `museCommand` | 空 | `muse` 路径；空 = 自动定位官方安装器的原生二进制 / PATH |
| `museApprovalMode` | `allowAll` | `muse_delegate` 一次性调用的审批模式：`allowAll` / `promptUnmatched` / `onRequest` / `denyUnmatched`。Muse 页面的审批模式在页面「设置」里单独配置，默认 `onRequest` |
| `timeoutSec` | `1800` | 单次委派的超时秒数；`0` = 不设插件级超时 |
| `maxResultChars` | `12000` | 回传给模型的最大字符数，超出截断并提示 |

### 工作区是怎么选的

默认工作区按以下顺序解析（前者优先）：

1. 「新建会话」对话框里选择并保存过的工作区（Codex 存在 `~/.dsh/agent-delegation-codex.json`，Muse 存在 `~/.dsh/agent-delegation-muse.json`）；
2. 插件配置 `defaultWorkspace`（在 DSH 插件 → **Codex 会话与外部 Agent** 的配置里填绝对路径）；
3. DSH 已登记工作区列表里**最新（排最前）的一个**（`workspaceRegistry.list()` 返回顺序的第一项）。DSH 0.4 起读取 `workspaceRegistry.environments.mainDirectory(workspace.defaultEnvironmentId)`；DSH 0.3 仍读 `workspace.path`；
4. DSH 的默认工作目录：`workingDirectory.get()`（无会话参数时可能抛错，会被跳过）→ `workingDirectory.defaultDirectory`；
5. 进程当前目录。

没有设置 1、2 时，页面会落到第 3 步。你之前看到 `D:\projects\2.28` 就是这个原因——它是当时 DSH 工作区列表中最新的项目（2026-12-22 01:45 UTC 创建/更新），不是写死的。要固定成某个项目：新建会话时在对话框里填一次（该 Agent 会记住），或在插件配置里填 `defaultWorkspace`（对所有 Agent 页面生效）。

> **DSH 0.4 兼容**：0.3.5 起同时支持 DSH `0.3.x` 与 `0.4.x`。DSH 0.4 的 workspace 存储域升到 v3、移除了 `Workspace.path`，默认工作区改按 `defaultEnvironmentId` 解析（见上）；`engines.dsh` 已相应放宽为 `^0.3.0-rc.2 || ^0.4.0-alpha.1`。

## 使用

### Codex 会话页面

1. 打开 DSH 左侧边栏的 **Agent 会话**，Agent 下拉选择 **Codex**。
2. 直接输入消息；Enter 发送，Shift+Enter 换行。第一次发送会以当前设置（模型、强度、审批策略、沙箱）和当前工作区创建 thread。
3. 之后可以在同一对话里继续追问；用左侧对话列表切换历史。点「新对话」→「与 Codex 新对话」→ 在 **新建会话** 对话框里确认工作区后点「开始会话」开始新 thread。
4. 需要审批时在底部卡片选择；顶部实时显示订阅额度、上下文 token 用量。
5. 右上角「设置」修改模型/强度/审批策略/沙箱；「刷新」重新读取额度、模型与对话列表。工作区在新建会话时设置。

> 如果页面显示连接错误，点「重试」或「刷新」：插件会尝试重启 `codex app-server` 并恢复上次对话。请确认 `codex --version` 可用且已 `codex login`。

### Muse 会话页面

1. 在终端运行一次 `muse login`（浏览器确认 Meta 账号）；确认 `muse --version` 可用。
2. 在 **Agent 会话** 页面的 Agent 下拉切到 **Muse**（或点「新对话」→「与 Muse 新对话」）。
3. 输入消息，Enter 发送、Shift+Enter 换行；顶部选择模型与推理强度，齿轮里改审批模式；工作区在「新对话」→ 新建会话对话框里设置。
4. 有工具审批时在底部卡片选择；顶部实时显示 Muse 订阅额度和上下文 token。
5. 左侧列表切换历史 Muse 会话或点「新对话」。

### 一次性委派工具

安装启用后直接对 DSH 说，例如：

- 「用 codex 实现 `src/cache.ts` 里的 LRU 缓存，并跑测试。完成后告诉我改了哪些文件。」
- 「让 muse 看一下 `docs/design.md`，独立评估这个方案的风险，给出 5 条改进建议。」
- 「同一个问题分别问 codex 和 muse，比较结论。」

模型会调用 `codex_delegate` / `muse_delegate`，把 `prompt` 作为完整任务交给外部 Agent。外部 Agent 的中间工具活动不会显示在 DSH 对话里，只有最终回答（以及耗时）会返回。

## 已知限制（v0.2）

- **Codex 页面同一时间只有一个活动 thread**；运行中不能切换对话或切换工作区（可先停止）。页面重载后会自动恢复上次 thread。
- **Muse 页面同样一次只活动一个 session**；运行中不能切换会话/工作区。Muse 需要先 `muse login`；未登录时发送会明确报错。
- **`codex_delegate` / `muse_delegate` 仍是一次性**，不支持追问、续聊，也没有实时进度；它们的 `prompt` 必须自包含。
- **Codex 页面是独立的 Codex 会话**，不共享当前 DSH 对话上下文（和 Orca 的 Chat 一样，它保留自己的 thread 历史）。
- 审批目前支持 Codex 的**命令执行**和**文件修改**审批；权限提升（permissions）、MCP elicitation、userInput 等更少见请求会以错误返回并显示提示，尚未实现交互卡片。
- Muse 页面支持工具审批（`onApproval` + `availableChoices`）；Muse 的 userInput 提问卡片等更少见交互尚未实现。
- **仅两个后端**：Codex、Muse；后续版本再扩展其他 Agent。
- **Muse 未登录时**会得到明确的 `not logged in` 错误（先运行 `muse login`）。
- 结果过长会按 `maxResultChars` 截断。
- 目前只在 **Windows** 上做了实机验证（Codex `codex exec` 与 `app-server` 真实调用通过；Muse 的 SDK 握手/会话启动/登录错误路径验证通过，真实回答需先 `muse login`）。macOS / Linux 的路径解析逻辑相同但未实测。

## 开发

```powershell
pnpm install
pnpm typecheck
pnpm test
pnpm build
```

目录结构：

- `src/index.ts` — 插件入口：注册工具、解析工作区、调用 runner
- `src/codex-run.ts` — Codex CLI 定位、`codex exec` 参数、JSONL 解析、超时/取消
- `src/codex-appserver.ts` — 官方 `codex app-server` JSON-RPC 客户端（stdio）
- `src/codex-chat.ts` — Codex 会话状态机：线程、流式事件、审批、额度、模型、设置持久化
- `src/codex-chat-routes.ts` — 页面用的 loopback HTTP 路由（state / SSE events / action）
- `src/client/index.tsx` — Agent 会话页面（单一侧边栏入口 + Codex/Muse 切换与新建菜单）
- `src/muse-chat.ts` — Muse 会话服务：官方 MSP SDK、流式 item/delta、审批、额度、模型、会话历史与设置
- `src/chat-providers.ts` — Host 侧聊天 provider 注册表与默认工作区解析（`CHAT_PROVIDERS`）
- `src/muse-run.ts` — Muse 二进制解析、官方 SDK 调用、超时/取消
- `src/config.ts` — Schemastery 配置 schema

## License

MIT
