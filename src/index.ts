/**
 * DSH plugin: delegate self-contained tasks to external coding agents.
 *
 * v0.2 adds a full Codex chat page (persistent multi-turn threads, streaming
 * events, approvals, model/effort selection and subscription quota) built on
 * the official `codex app-server` JSON-RPC protocol, alongside the one-shot
 * tools:
 *  - `codex_delegate` → OpenAI Codex CLI's official `codex exec` mode
 *  - `muse_delegate`  → Meta Muse Code via the official `@muse-code/sdk` (MSP)
 *
 * Both run in the caller's workspace and return only the external agent's
 * final answer. They are one-shot: no follow-up messages, no context sharing.
 */

import type { Context } from '@deepseek-ai/cordis'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { Config, DEFAULT_CONFIG, type Config as ConfigType } from './config.js'
import { DelegationError, runCodex } from './codex-run.js'
import { runMuse } from './muse-run.js'
import { CodexChatService } from './codex-chat.js'
import { registerCodexChatRoutes, registerMuseChatRoutes } from './codex-chat-routes.js'
import { MuseChatService } from './muse-chat.js'

export { Config } from './config.js'
export { DEFAULT_CONFIG } from './config.js'
export { runCodex, buildCodexExecArgs, parseCodexJsonl, resolveCodexLaunch, launchForCodexCandidate } from './codex-run.js'
export { resolveMuseBinary, runMuse } from './muse-run.js'
export type { MuseClientLike, MuseRunOptions, MuseSessionLike, MuseSpawn } from './muse-run.js'
export type { Config as AgentDelegationConfig } from './config.js'
export { CodexAppServerClient } from './codex-appserver.js'
export { CodexChatService, approvalChoices, sandboxPolicyFor } from './codex-chat.js'
export type { CodexChatSettings, CodexChatSnapshot, CodexChatServiceOptions } from './codex-chat.js'
export { registerCodexChatRoutes } from './codex-chat-routes.js'
export { registerMuseChatRoutes, registerChatRoutes } from './codex-chat-routes.js'
export { MuseChatService } from './muse-chat.js'
export type { MuseChatSettings, MuseChatSnapshot, MuseChatServiceOptions } from './muse-chat.js'

export const name = 'agent-delegation'
export const inject = ['tools']

const DEFAULTS: ConfigType = DEFAULT_CONFIG

const TEXT_OUTPUT = {
  schema: { type: 'string' as const },
  render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }],
}

interface ToolExecLike {
  agent?: unknown
  signal: AbortSignal
}

async function resolveCallerCwd(ctx: Context, exec: ToolExecLike): Promise<string> {
  const wd = (ctx as unknown as { get?: (name: string) => unknown }).get?.('workingDirectory') as
    | { ensure?: (agent: unknown, signal: AbortSignal) => Promise<string> }
    | undefined
  if (wd !== undefined && typeof wd.ensure === 'function' && exec.agent !== undefined) {
    try {
      const cwd = await wd.ensure(exec.agent, exec.signal)
      if (typeof cwd === 'string' && cwd.length > 0) return cwd
    } catch { /* fall through to process cwd */ }
  }
  return process.cwd()
}

function formatResult(agent: string, result: { text: string; truncated: boolean; durationMs: number }): string {
  const suffix = result.truncated
    ? `\n\n[结果已截断：仅返回前 ${result.text.length} 个字符。请让 ${agent} 把完整结果写入工作区文件后再引用。]`
    : ''
  return `${result.text}${suffix}\n\n— ${agent} 委派完成（${(result.durationMs / 1000).toFixed(1)}s）`
}

function registerTool(ctx: Context, definition: ToolDefinition): void {
  const register = () => ctx.tools.register(definition)
  const effect = (ctx as unknown as { effect?: (callback: () => unknown) => unknown }).effect
  if (typeof effect === 'function') effect(register)
  else register()
}

export function apply(ctx: Context, config: ConfigType = DEFAULTS): void {
  const settings: ConfigType = { ...DEFAULTS, ...(config ?? {}) }
  const timeoutSec = Number.isFinite(settings.timeoutSec) && settings.timeoutSec > 0 ? settings.timeoutSec : 0
  const maxResultChars = settings.maxResultChars > 0 ? settings.maxResultChars : 12_000

  // The Codex chat page is a browser surface; only profiles with a webServer
  // and an inject-capable context need the host service (and its state file).
  if (settings.codexEnabled && typeof (ctx as unknown as { inject?: unknown }).inject === 'function') {
    const service = new CodexChatService({
      codexCommand: settings.codexCommand,
      defaultModel: settings.codexModel,
      defaultSandbox: settings.codexSandbox,
      defaultApprovalPolicy: settings.codexApprovalPolicy,
      defaultWorkspace: settings.codexWorkspace,
      resolveWorkspace: () => {
        try {
          const value = (ctx as unknown as { get?: (name: string) => unknown }).get?.('workingDirectory') as
            | { get?: () => unknown }
            | undefined
          const cwd = value?.get?.()
          return typeof cwd === 'string' ? cwd : undefined
        } catch {
          /* try the workspace registry below */
        }
        try {
          const registry = (ctx as unknown as { get?: (name: string) => unknown }).get?.('workspaceRegistry') as
            | { list?: () => Array<{ path?: unknown }> }
            | undefined
          const workspaces = registry?.list?.()
          if (Array.isArray(workspaces)) {
            for (const workspace of workspaces) {
              if (typeof workspace.path === 'string' && workspace.path.length > 0) return workspace.path
            }
          }
        } catch {
          /* no registry: CodexChatService falls back to process.cwd() */
        }
        return undefined
      },
      ...(ctx.logger === undefined ? {} : { logger: ctx.logger }),
    })
    const effect = (ctx as unknown as { effect?: (callback: () => unknown) => unknown }).effect
    if (typeof effect === 'function') effect(() => () => { void service.dispose() })
    registerCodexChatRoutes(ctx, service, ctx.logger)
  }

  // The Muse chat page uses the same browser/HTTP surface but its own host
  // service, backed by the official @muse-code/sdk (MSP) over `muse serve`.
  if (settings.museEnabled && typeof (ctx as unknown as { inject?: unknown }).inject === 'function') {
    const museService = new MuseChatService({
      museCommand: settings.museCommand,
      defaultApprovalPolicy: 'onRequest',
      resolveWorkspace: () => {
        try {
          const value = (ctx as unknown as { get?: (name: string) => unknown }).get?.('workingDirectory') as
            | { get?: () => unknown }
            | undefined
          const cwd = value?.get?.()
          return typeof cwd === 'string' ? cwd : undefined
        } catch {
          /* try the workspace registry below */
        }
        try {
          const registry = (ctx as unknown as { get?: (name: string) => unknown }).get?.('workspaceRegistry') as
            | { list?: () => Array<{ path?: unknown }> }
            | undefined
          const workspaces = registry?.list?.()
          if (Array.isArray(workspaces)) {
            for (const workspace of workspaces) {
              if (typeof workspace.path === 'string' && workspace.path.length > 0) return workspace.path
            }
          }
        } catch {
          /* fall through */
        }
        return undefined
      },
      ...(ctx.logger === undefined ? {} : { logger: ctx.logger }),
    })
    const effect = (ctx as unknown as { effect?: (callback: () => unknown) => unknown }).effect
    if (typeof effect === 'function') effect(() => () => { void museService.dispose() })
    registerMuseChatRoutes(ctx, museService, ctx.logger)
  }

  if (settings.codexEnabled) {
    registerTool(ctx, defineTool({
      name: 'codex_delegate',
      description:
        'Delegate a self-contained task to the local OpenAI Codex CLI (official `codex exec` mode) and get back its final answer. '
        + 'Codex runs as a fresh, isolated session in the current workspace with its own native config/login, tools and sandbox; it can read and edit workspace files (default sandbox: workspace-write). '
        + 'It does NOT see this conversation, so include every needed detail, file path and acceptance criterion in `prompt`. One-shot: no follow-up messages or resume. '
        + 'Useful for independent implementation, code review, debugging, research, or a second opinion from a different model family. '
        + 'Codex may run for several minutes; call independent delegations in parallel.',
      parameters: {
        prompt: {
          type: 'string',
          required: true,
          description: 'Complete, self-contained task prompt for Codex. It cannot see the DSH conversation; restate all needed context.',
        },
      },
      output: TEXT_OUTPUT,
      ...(timeoutSec > 0 ? { timeoutMs: timeoutSec * 1_000 + 5_000 } : {}),
      execute: async (args: { prompt: string }, exec: ToolExecLike) => {
        const cwd = await resolveCallerCwd(ctx, exec)
        ctx.logger?.info?.(`agent-delegation: codex_delegate started in ${cwd} (${args.prompt.length} chars)`)
        const result = await runCodex({
          prompt: args.prompt,
          cwd,
          ...(settings.codexCommand.trim().length > 0 ? { command: settings.codexCommand.trim() } : {}),
          ...(settings.codexModel.trim().length > 0 ? { model: settings.codexModel.trim() } : {}),
          sandbox: settings.codexSandbox,
          timeoutSec,
          maxResultChars,
          signal: exec.signal,
        })
        ctx.logger?.info?.(`agent-delegation: codex_delegate finished in ${result.durationMs}ms`)
        return formatResult('Codex', result)
      },
    }))
  }

  if (settings.museEnabled) {
    registerTool(ctx, defineTool({
      name: 'muse_delegate',
      description:
        'Delegate a self-contained task to the local Meta Muse Code agent (official @muse-code/sdk over the Muse Session Protocol) and get back its final answer. '
        + 'Muse starts a fresh session in the current workspace using the installed `muse` CLI and its native login/config. '
        + 'It does NOT see this conversation, so include every needed detail, file path and acceptance criterion in `prompt`. One-shot: no follow-up messages or resume. '
        + 'Useful for independent implementation, code review, debugging, research, or a second opinion from a different model family. '
        + 'Muse may run for several minutes; call independent delegations in parallel.',
      parameters: {
        prompt: {
          type: 'string',
          required: true,
          description: 'Complete, self-contained task prompt for Muse. It cannot see the DSH conversation; restate all needed context.',
        },
      },
      output: TEXT_OUTPUT,
      ...(timeoutSec > 0 ? { timeoutMs: timeoutSec * 1_000 + 5_000 } : {}),
      execute: async (args: { prompt: string }, exec: ToolExecLike) => {
        const cwd = await resolveCallerCwd(ctx, exec)
        ctx.logger?.info?.(`agent-delegation: muse_delegate started in ${cwd} (${args.prompt.length} chars)`)
        const result = await runMuse({
          prompt: args.prompt,
          cwd,
          ...(settings.museCommand.trim().length > 0 ? { command: settings.museCommand.trim() } : {}),
          approvalMode: settings.museApprovalMode,
          timeoutSec,
          maxResultChars,
          signal: exec.signal,
        })
        ctx.logger?.info?.(`agent-delegation: muse_delegate finished in ${result.durationMs}ms`)
        return formatResult('Muse', result)
      },
    }))
  }
}

// Re-export for consumers/tests that need to identify delegation failures.
export { DelegationError }
