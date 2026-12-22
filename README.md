# dsh-agent-delegation

Let a **DeepSeek Harness (DSH)** agent delegate a self-contained task to an external coding agent. v0.1 supports two backends:

| Tool | Backend | Official interface |
|---|---|---|
| `codex_delegate` | OpenAI Codex CLI | `codex exec` non-interactive mode (`--json`) |
| `muse_delegate` | Meta Muse Code | `@muse-code/sdk` (Muse Session Protocol, `muse serve`) |

> This is a third-party community plugin, not an official DeepSeek, OpenAI or Meta plugin. It calls only each product's **official CLI / SDK** using the login already present on this machine.

## What it does

- Adds two model-facing tools to DSH: `codex_delegate` and `muse_delegate`. The model calls them when a task should be handed to another agent/model.
- Each call starts a fresh, isolated external session in the **caller's current workspace** and returns only the final answer (or a safe failure diagnostic).
- **One-shot**: no follow-up messages, resume, or shared DSH conversation history — `prompt` must be self-contained (context, paths, acceptance criteria).
- Supports cancellation (`AbortSignal`) and timeout: cancelling the DSH tool call or hitting the timeout terminates the external subprocess.

## Why this is the standard, account-safe route

- **Official surfaces only**: Codex through `codex exec`; Muse through the official `@muse-code/sdk` driving `muse serve`. No browser automation, token copying, private API reverse-engineering, or session hijacking.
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
| `codexEnabled` | `true` | Register `codex_delegate` |
| `codexCommand` | empty | Path to `codex` executable / `.cmd` / `.js`; empty = `codex` on PATH |
| `codexModel` | empty | Optional `--model`; empty = Codex native default |
| `codexSandbox` | `workspace-write` | Passed to `codex exec --sandbox`: `read-only` / `workspace-write` / `danger-full-access` |
| `museEnabled` | `true` | Register `muse_delegate` |
| `museCommand` | empty | Path to `muse`; empty = auto-locate the official installer's native binary / PATH |
| `museApprovalMode` | `allowAll` | Muse session tool-approval mode: `allowAll` / `promptUnmatched` / `onRequest` / `denyUnmatched`. `allowAll` disables per-tool confirmation (similar to unattended `muse exec`), while the Muse host **sandbox stays on by default**; use `denyUnmatched` for a stricter posture |
| `timeoutSec` | `1800` | Cooperative timeout per delegation in seconds; `0` = no plugin timeout |
| `maxResultChars` | `12000` | Maximum characters of the final answer returned to the model; longer answers are truncated with a notice |

## Usage

Just ask DSH, for example:

- "Use codex to implement the LRU cache in `src/cache.ts` and run the tests. Tell me which files you changed."
- "Ask muse to review `docs/design.md` independently and give 5 concrete risks."
- "Ask both codex and muse the same question and compare."

The model calls `codex_delegate` / `muse_delegate` with a complete `prompt`. The external agent's intermediate tool activity is not shown in the DSH thread; only the final answer (and duration) returns.

## Known limitations (v0.1)

- **One-shot**: no follow-ups, resume, or reuse of external sessions.
- **No live progress**: the DSH tool call shows running until the external agent finishes.
- **No shared DSH context**: the external agent cannot see this conversation; `prompt` must be self-contained.
- **Two backends only**: Codex and Muse; others may come later.
- If Muse is not logged in, the error is explicit (`not logged in`); run `muse login` first.
- Long results are truncated to `maxResultChars`.
- Verified on **Windows** only: real Codex call passed; Muse SDK handshake/session start/login-error path passed; a real Muse answer requires `muse login` first. macOS / Linux resolution logic is identical but untested here.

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
- `src/muse-run.ts` — Muse binary resolution, official SDK call, timeout/abort
- `src/config.ts` — Schemastery config schema

## License

MIT
