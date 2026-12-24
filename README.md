# dsh-agent-delegation

Use external coding agents directly inside **DeepSeek Harness (DSH)**. The left sidebar has a single **Agent 会话** entry with an **Agent dropdown** to switch between and create full **Codex** / **Muse** (and future) chat sessions (multi-turn threads, streaming events, approvals, subscription quota, model selection and a settings menu), alongside the two one-shot delegation tools:

| Tool | Backend | Official interface |
|---|---|---|
| `codex_delegate` | OpenAI Codex CLI | `codex exec` non-interactive mode (`--json`) |
| `muse_delegate` | Meta Muse Code | `@muse-code/sdk` (Muse Session Protocol, `muse serve`) |

> This is a third-party community plugin, not an official DeepSeek, OpenAI or Meta plugin. It calls only each product's **official CLI / SDK** using the login already present on this machine.

## One entry: Agent 会话 (since 0.3.1; agent picker is a dropdown since 0.3.2)

The left sidebar has a single **Agent 会话** entry (no separate Codex / Muse entries). Inside:

- An **Agent** dropdown at the top of the page sidebar (currently **Codex** / **Muse**, with future agents appearing there too without eating sidebar width); the last selected agent is remembered.
- **新对话** opens a scrollable menu to pick "与 Codex 新对话" or "与 Muse 新对话"; that opens a **新建会话** dialog to confirm the Agent and **工作区目录** before clicking 开始会话.
- The selected provider drives the session list, model/effort dropdowns, approval options and settings menu; each provider keeps its own active session, settings and history.
- Extension: the browser `CHAT_CONFIGS` and the host `CHAT_PROVIDERS` are registries. Adding another agent means adding one page config, one host service and its route descriptor; the entry, agent dropdown, new-session menu, shared route guards and authentication are reused automatically.

## Codex chat page (new in 0.2.0)

After installing and enabling the bundle, open **Agent 会话** in the left sidebar and pick **Codex** in the Agent dropdown (default) for an Orca-style Codex chat page:

- **Keep chatting**: each conversation is a Codex thread. Send follow-ups in the same thread, switch between recent threads for the workspace (resumed with `thread/resume`), or start a new one. The active thread and settings persist in `~/.dsh/agent-delegation-codex.json` and are restored after a page refresh or plugin reload.
- **Streaming process**: renders the real `codex app-server` event stream — answer text appears token by token; reasoning summaries (collapsible), commands with live output, file changes with diffs, tool calls and the plan checklist all show up as they happen.
- **Approvals**: when Codex asks to run a command or write outside the workspace, a card appears above the composer and **you** choose allow once / allow for session / decline / cancel turn. The choices come from Codex's `availableDecisions`; there is no agent-facing auto-approve path.
- **Subscription quota**: the top bar shows the account (ChatGPT type, email, plan), the 5-hour and weekly usage percentages and reset countdowns, refreshed live from `account/rateLimits/updated`. API-key accounts show as having no subscription quota bars.
- **Model selection**: the model dropdown comes from Codex's `model/list` (the models available to your account); the reasoning-effort dropdown updates to the selected model's supported values. Model and effort are sent with every `turn/start`.
- **Workspace is chosen when creating a session**: clicking 新对话 / 与 X 新对话 opens a **新建会话** dialog where you confirm the Agent and **工作区目录** before clicking 开始会话. For the same agent the current workspace is prefilled; switching to another agent leaves it blank so that agent's saved/default workspace is used. Confirming saves the workspace first and then creates the new session; the agent remembers that directory.
- **Settings menu**: the gear opens a dialog to edit and persist model, effort, approval policy (`on-request` / `untrusted` / `never`) and sandbox mode (`workspace-write` / `read-only` / `danger-full-access`); they take effect from the next turn. Workspace is not edited here — it is chosen when creating a session.
- **Stop**: clicking 停止 while a turn runs calls `turn/interrupt`.

Under the hood it starts **one long-lived official `codex app-server` child process** (stdio JSON-RPC 2.0) — the same official protocol Orca's Codex Chat mode uses (`initialize`, `thread/start`, `turn/start`, `turn/interrupt`, `model/list`, `account/rateLimits/read`, …). It uses your existing `~/.codex` login/config; no token copying, browser automation or private APIs.

## Muse chat page (new in 0.3.0)

Switch the **Agent** dropdown at the top of the **Agent 会话** sidebar to **Muse**. It shares the same UI as the Codex page, backed by the official **`@muse-code/sdk` (Muse Session Protocol)** driving one long-lived `muse serve --trust-workspace` child:

- **Keep chatting**: multiple turns in one Muse session; the sidebar lists sessions for the workspace (`listSessions`) and restores one with `resumeSession`; **新对话** starts a new session. The active session and settings persist in `~/.dsh/agent-delegation-muse.json`.
- **Streaming**: consumes `sendUserTurn()`'s `turn.items()` and `turn.deltas()` to render answer text token by token, reasoning summaries, tool calls (`toolCall` / `userShell` → command card with output and exit code) and other Muse events.
- **Approvals**: registers `session.onApproval`; when Muse asks to approve a tool, a card shows the tool name, arguments and reason, with buttons generated from Muse's `availableChoices` (e.g. allow once / allow for session / deny). Only you can choose; the plugin submits the chosen `choiceId` to the SDK.
- **Subscription quota**: `client.readUsage()` fills the top quota bars (tier, window/weekly used percentages and reset countdowns) and context token usage. If not logged in or unavailable, the page asks you to run `muse login`.
- **Model and effort**: models come from `client.listModels()`; selecting one calls `setModel` (with `providerId` / `profileId`) and `setReasoningEffort` on the session.
- **Workspace is chosen when creating a session**: same as Codex — 新对话 → 新建会话 dialog; the same agent prefills the current workspace and switching to Muse leaves it blank to use Muse's saved/default workspace.
- **Settings menu**: model, effort and Muse approval mode (`onRequest` / `promptUnmatched` / `allowAll` / `denyUnmatched`). Muse has no Codex sandbox modes, so there is no sandbox field (it always runs `--trust-workspace` while the Muse host sandbox stays on).
- **Stop**: 停止 calls `turn.interrupt()`.

> The Muse page needs a one-time `muse login` (Meta account approval in the browser). Before login the page still opens and shows local session history, but sending fails with a `muse login` hint and quota is empty.

## What it does

- In addition to the Codex and Muse chat pages, adds two model-facing tools to DSH: `codex_delegate` and `muse_delegate`, for one-shot self-contained delegation.
- Each call starts a fresh, isolated external session in the **caller's current workspace** and returns only the final answer (or a safe failure diagnostic).
- **One-shot**: no follow-up messages, resume, or shared DSH conversation history — `prompt` must be self-contained (context, paths, acceptance criteria).
- Supports cancellation (`AbortSignal`) and timeout: cancelling the DSH tool call or hitting the timeout terminates the external subprocess.

## Why this is the standard, account-safe route

- **Official surfaces only**: the Codex chat page uses the official `codex app-server` protocol; `codex_delegate` uses `codex exec --json`; Muse uses the official `@muse-code/sdk` driving `muse serve`. No browser automation, token copying, private API reverse-engineering, or session hijacking.
- **Your own login**: Codex reuses `~/.codex` config/login; Muse reuses the local `muse` login (`muse login`). The plugin stores no account credentials.
- **No safety bypass**: Codex runs with `--sandbox workspace-write` by default (configurable to `read-only`); the Muse host keeps its sandbox on by default, and `museApprovalMode` only controls per-tool confirmation (see config). No multi-account rotation, concurrency farming, or quota abuse.
- Each product's terms still apply; the plugin does not change their billing, quotas or account policies.

## Prerequisites

### Codex CLI

```powershell
codex --version     # installed
codex login         # logged in (uses your existing Codex login)
```

When `where codex` finds `codex.cmd`, the plugin launches the sibling `node_modules/@openai/codex/bin/codex.js` directly with Node (no shell quoting or prompt in argv).

### Muse Code CLI

> **Note**: the "Muse from Meta" browser extension / desktop app and **Muse Code CLI (`muse`)** are different products. This plugin needs **Muse Code** (the terminal coding agent with `muse exec` / `muse serve`); the browser Muse alone is not enough.

Official install (Windows PowerShell):

```powershell
irm https://dev.meta.ai/install.ps1 | iex
```

macOS / Linux:

```bash
curl -fsSL https://dev.meta.ai/install.sh | bash
```

Then in a new terminal:

```powershell
muse --version      # Muse Code 1.5.1 ...
muse login          # approve a code in the browser to sign in with your Meta account
```

On Windows the official installer installs to `%LOCALAPPDATA%\Programs\muse` with a `muse.cmd` shim and a versioned native `muse-bin-<version>.exe`. `@muse-code/sdk` on its own looks for `muse.exe` on PATH; this plugin reads `.muse-version` beside the shim and resolves the native `muse-bin-*.exe`, so **leave `museCommand` empty** (if auto-resolution fails, point `museCommand` at the native exe explicitly).

## Install the plugin

In DSH Desktop open **Plugins → Add plugin** and choose this directory (`D:\projects\dsh-agent-delegation`), or use the DSH CLI:

```powershell
dsh plugin --profile desktop add D:\projects\dsh-agent-delegation
```

A local install links this directory into the profile. After enabling, the new tools are available from the next model request. After editing the source, run `pnpm build` and re-enable the row in Plugins to reload (no restart needed).

## Configuration

Configure under **Plugins → Agent delegation** in DSH. Every field is optional:

| Field | Default | Meaning |
|---|---|---|
| `codexEnabled` | `true` | Enable the Codex chat page and `codex_delegate` |
| `codexCommand` | empty | Path to `codex` executable / `.cmd` / `.js`; empty = `codex` on PATH |
| `codexModel` | empty | Default model for the Codex page (also `--model` for `codex_delegate`); empty = Codex default |
| `codexSandbox` | `workspace-write` | Default sandbox for new chat threads, and passed to `codex exec --sandbox`: `read-only` / `workspace-write` / `danger-full-access` |
| `defaultWorkspace` | empty | Default workspace shared by the Codex and Muse pages; empty = automatic (see below). The workspace chosen in the 新建会话 dialog overrides it and is remembered per agent |
| `codexApprovalPolicy` | `on-request` | Default approval policy for new Codex chat threads: `on-request` / `untrusted` / `never` |
| `museEnabled` | `true` | Enable the Muse chat page and `muse_delegate` |
| `museCommand` | empty | Path to `muse`; empty = auto-locate the official installer's native binary / PATH |
| `museApprovalMode` | `allowAll` | Approval mode for the one-shot `muse_delegate` tool: `allowAll` / `promptUnmatched` / `onRequest` / `denyUnmatched`. The Muse chat page configures its own approval mode in its settings menu (default `onRequest`) |
| `timeoutSec` | `1800` | Cooperative timeout per delegation in seconds; `0` = no plugin timeout |
| `maxResultChars` | `12000` | Maximum characters of the final answer returned to the model; longer answers are truncated with a notice |

### How the workspace is chosen

The default workspace is resolved in this order (first wins):

1. the directory chosen and saved in the **新建会话** dialog (Codex: `~/.dsh/agent-delegation-codex.json`; Muse: `~/.dsh/agent-delegation-muse.json`);
2. the plugin config `defaultWorkspace` (set an absolute path under DSH Plugins → **Codex 会话与外部 Agent**);
3. the **most recent** registered DSH workspace (the first item from `workspaceRegistry.list()`); since DSH 0.4 its directory comes from `workspaceRegistry.environments.mainDirectory(workspace.defaultEnvironmentId)`, while DSH 0.3 still reads `workspace.path`;
4. DSH's default working directory: `workingDirectory.get()` (it may throw without a session argument and is then skipped) → `workingDirectory.defaultDirectory`;
5. the process cwd.

Without 1 or 2 the page falls to step 3. That is why you saw `D:\projects\2.28`: it was the newest workspace in DSH's registry (created/updated 2026-12-22 01:45 UTC), not a hardcoded path. To pin a project, enter it once in the 新建会话 dialog (remembered per agent) or set `defaultWorkspace` in the plugin config (applies to all agent pages).

> **DSH 0.4 compatibility**: since 0.3.5 the plugin supports DSH `0.3.x` and `0.4.x`. DSH 0.4 bumps the workspace storage domain to v3 and removes `Workspace.path`, so the default workspace resolves through `defaultEnvironmentId` as described above; `engines.dsh` is now `^0.3.0-rc.2 || ^0.4.0-alpha.1`.

## Usage

### Codex chat page

1. Open **Agent 会话** in the DSH left sidebar and pick **Codex** in the Agent dropdown.
2. Type a message; Enter sends, Shift+Enter inserts a newline. The first send creates a thread using the current workspace, model, effort, approval policy and sandbox.
3. Keep asking in the same thread; use the thread list to switch history. To start a new thread, click **新对话** → 与 Codex 新对话, confirm the workspace in the **新建会话** dialog, then click 开始会话.
4. Answer approval cards at the bottom; the top bar shows live subscription quota and context token usage.
5. The gear edits model / effort / approval policy / sandbox; 刷新 re-reads quota, models and threads. Workspace is set when creating a new session.

> If the page shows a connection error, click 重试 or 刷新: the plugin restarts `codex app-server` and tries to restore the last thread. Make sure `codex --version` works and you have run `codex login`.

### Muse chat page

1. Run `muse login` once in a terminal (approve the Meta account in the browser); make sure `muse --version` works.
2. Switch the Agent dropdown in **Agent 会话** to **Muse** (or click 新对话 → 与 Muse 新对话).
3. Send a message (Enter sends, Shift+Enter inserts a newline); pick model/effort at the top and use the gear for approval mode; set the workspace in the **新建会话** dialog opened from 新对话.
4. Answer tool-approval cards at the bottom; quota and context usage are shown at the top.
5. Switch Muse sessions from the sidebar or start a new one with 新对话.

### One-shot delegation tools

Just ask DSH, for example:

- "Use codex to implement the LRU cache in `src/cache.ts` and run the tests. Tell me which files you changed."
- "Ask muse to review `docs/design.md` independently and give 5 concrete risks."
- "Ask both codex and muse the same question and compare."

The model calls `codex_delegate` / `muse_delegate` with a complete `prompt`. The external agent's intermediate tool activity is not shown in the DSH thread; only the final answer (and duration) returns.

## Known limitations (v0.2)

- **The Codex page has one active thread at a time**; while a turn is running you cannot switch threads/workspace (stop first). A page reload restores the last thread.
- **The Muse page also has one active session at a time**; no switching sessions/workspace while it runs. Muse requires `muse login`; without it sending fails with a clear error.
- **`codex_delegate` / `muse_delegate` remain one-shot**: no follow-ups, resume or live progress; their `prompt` must be self-contained.
- **The Codex page is its own Codex session** and does not share the current DSH conversation context (like Orca's Chat, it keeps its own thread history).
- Approvals currently cover Codex **command execution** and **file change** requests; rarer permission-upgrade (`permissions`), MCP elicitation and userInput requests are returned as errors with a notice, without interactive cards yet.
- The Muse page supports tool approvals (`onApproval` + `availableChoices`); rarer Muse interactions such as userInput question cards are not implemented yet.
- **Two backends only**: Codex and Muse; others may come later.
- If Muse is not logged in, the error is explicit (`not logged in`); run `muse login` first.
- Long results are truncated to `maxResultChars`.
- Verified on **Windows** only: real Codex `codex exec` and `app-server` calls passed; Muse SDK handshake/session start/login-error path passed; a real Muse answer requires `muse login` first. macOS / Linux resolution logic is identical but untested here.

## Development

```powershell
pnpm install
pnpm typecheck
pnpm test
pnpm build
```

Layout:

- `src/index.ts` — plugin entry: tool registration, workspace resolution, runners
- `src/codex-run.ts` — Codex CLI resolution, `codex exec` args, JSONL parsing, timeout/abort
- `src/codex-appserver.ts` — official `codex app-server` JSON-RPC client (stdio)
- `src/codex-chat.ts` — Codex chat state: threads, streaming events, approvals, quota, models, persisted settings
- `src/codex-chat-routes.ts` — loopback HTTP routes for the page (state / SSE events / action)
- `src/client/index.tsx` — the Agent 会话 page (single sidebar entry + Agent dropdown and new-session menu)
- `src/muse-chat.ts` — Muse chat service: official MSP SDK, streaming items/deltas, approvals, quota, models, session history and settings
- `src/chat-providers.ts` — host-side chat provider registry and default workspace resolution (`CHAT_PROVIDERS`)
- `src/muse-run.ts` — Muse binary resolution, official SDK call, timeout/abort
- `src/config.ts` — Schemastery config schema

## License

MIT
