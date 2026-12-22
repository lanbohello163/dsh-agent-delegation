# dsh-agent-delegation

让 **DeepSeek Harness (DSH)** 的 Agent 把任务委派给外部编程 Agent。第一版支持两个后端：

| 工具 | 后端 | 官方接口 |
|---|---|---|
| `codex_delegate` | OpenAI Codex CLI | `codex exec` 非交互模式（`--json`） |
| `muse_delegate` | Meta Muse Code | `@muse-code/sdk`（Muse Session Protocol，`muse serve`） |

> 这是第三方社区插件，不是 DeepSeek、OpenAI 或 Meta 官方发布的插件。它只调用各家**官方 CLI / SDK**，并使用你本机已有的登录态。

## 它做什么

- 给 DSH 的模型新增两个工具：`codex_delegate`、`muse_delegate`。模型在需要「换一个模型 / 另一个 Agent 来做」时会自行调用，无需手动敲命令。
- 每次调用都会在**调用者当前工作区**新起一个隔离的外部 Agent 会话，只把最终回答（或安全的失败诊断）返回给 DSH。
- **一次性**：不能追问、续聊或恢复外部会话，也不共享当前 DSH 对话历史——`prompt` 必须自包含（背景、路径、验收标准）。
- 支持 `AbortSignal` 取消和超时：DSH 中取消工具调用或超时会终止外部子进程。

## 为什么这样调用（以及"别封号"）

- **只用官方方式**：Codex 用 `codex exec`，Muse 用官方 `@muse-code/sdk` 驱动 `muse serve`。不接管浏览器、不读取/复制登录 token、不逆向私有 API、不做浏览器自动化。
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
| `codexEnabled` | `true` | 是否注册 `codex_delegate` |
| `codexCommand` | 空 | `codex` 可执行文件 / `.cmd` / `.js` 路径；空 = 使用 PATH 中的 `codex` |
| `codexModel` | 空 | 可选 `--model`；空 = Codex 自身默认 |
| `codexSandbox` | `workspace-write` | 传给 `codex exec --sandbox`：`read-only` / `workspace-write` / `danger-full-access` |
| `museEnabled` | `true` | 是否注册 `muse_delegate` |
| `museCommand` | 空 | `muse` 路径；空 = 自动定位官方安装器的原生二进制 / PATH |
| `museApprovalMode` | `allowAll` | Muse 会话的工具审批模式：`allowAll` / `promptUnmatched` / `onRequest` / `denyUnmatched`。`allowAll` 关闭逐工具确认（类似 `muse exec` 的无人值守用法），但 Muse host 的**沙箱仍默认开启**；如果更保守可设为 `denyUnmatched`（只允许策略匹配的工具） |
| `timeoutSec` | `1800` | 单次委派的超时秒数；`0` = 不设插件级超时 |
| `maxResultChars` | `12000` | 回传给模型的最大字符数，超出截断并提示 |

## 使用

安装启用后直接对 DSH 说，例如：

- 「用 codex 实现 `src/cache.ts` 里的 LRU 缓存，并跑测试。完成后告诉我改了哪些文件。」
- 「让 muse 看一下 `docs/design.md`，独立评估这个方案的风险，给出 5 条改进建议。」
- 「同一个问题分别问 codex 和 muse，比较结论。」

模型会调用 `codex_delegate` / `muse_delegate`，把 `prompt` 作为完整任务交给外部 Agent。外部 Agent 的中间工具活动不会显示在 DSH 对话里，只有最终回答（以及耗时）会返回。

## 已知限制（v0.1）

- **一次性执行**：不支持追问、续聊或复用外部会话。
- **无实时进度**：调用期间 DSH 只显示工具运行中，直到外部 Agent 结束才返回最终结果。
- **不共享 DSH 上下文**：外部 Agent 看不到当前对话；`prompt` 必须写完整。
- **仅两个后端**：Codex、Muse；后续版本再扩展其他 Agent。
- **Muse 未登录时**会得到明确的 `not logged in` 错误（先运行 `muse login`）。
- 结果过长会按 `maxResultChars` 截断。
- 目前只在 **Windows** 上做了实机验证（Codex 真实调用通过；Muse 的 SDK 握手/会话启动/登录错误路径验证通过，真实回答需先 `muse login`）。macOS / Linux 的路径解析逻辑相同但未实测。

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
- `src/muse-run.ts` — Muse 二进制解析、官方 SDK 调用、超时/取消
- `src/config.ts` — Schemastery 配置 schema

## License

MIT
