import type { Config } from './config.js'
import { CodexChatService } from './codex-chat.js'
import { MuseChatService } from './muse-chat.js'
import { registerCodexChatRoutes, registerMuseChatRoutes, type ChatRouteServiceLike } from './codex-chat-routes.js'
import type { CodexLoggerLike } from './codex-appserver.js'

/**
 * Registry of chat providers exposed behind the single "Agent 会话" entry.
 * Adding another external agent means adding one descriptor here plus its
 * service and a matching `ChatPageConfig` in the browser half; the sidebar
 * entry, provider tabs, "new session with …" menu, shared HTTP guard and
 * authentication are already generic.
 */
export interface ChatProviderDescriptor {
  id: string
  enabled: (settings: Config) => boolean
  create: (
    settings: Config,
    resolveWorkspace: () => string | undefined,
    logger?: CodexLoggerLike,
  ) => ChatRouteServiceLike & { dispose(): Promise<void> }
  registerRoutes: (ctx: unknown, service: ChatRouteServiceLike, logger?: CodexLoggerLike) => void
}

export const CHAT_PROVIDERS: readonly ChatProviderDescriptor[] = [
  {
    id: 'codex',
    enabled: settings => settings.codexEnabled,
    create: (settings, resolveWorkspace, logger) => new CodexChatService({
      codexCommand: settings.codexCommand,
      defaultModel: settings.codexModel,
      defaultSandbox: settings.codexSandbox,
      defaultApprovalPolicy: settings.codexApprovalPolicy,
      defaultWorkspace: settings.defaultWorkspace,
      resolveWorkspace,
      ...(logger === undefined ? {} : { logger }),
    }),
    registerRoutes: (ctx, service, logger) => registerCodexChatRoutes(ctx, service, logger),
  },
  {
    id: 'muse',
    enabled: settings => settings.museEnabled,
    create: (settings, resolveWorkspace, logger) => new MuseChatService({
      museCommand: settings.museCommand,
      defaultWorkspace: settings.defaultWorkspace,
      defaultApprovalPolicy: 'onRequest',
      resolveWorkspace,
      ...(logger === undefined ? {} : { logger }),
    }),
    registerRoutes: (ctx, service, logger) => registerMuseChatRoutes(ctx, service, logger),
  },
]

/** Resolve the default workspace for the chat pages from the DSH context. */
export function resolveDshWorkspace(ctx: unknown): string | undefined {
  const getters = ctx as { get?: (name: string) => unknown }
  try {
    const value = getters.get?.('workingDirectory') as { get?: () => unknown } | undefined
    const cwd = value?.get?.()
    if (typeof cwd === 'string' && cwd.length > 0) return cwd
  } catch {
    /* try the workspace registry below */
  }
  try {
    const registry = getters.get?.('workspaceRegistry') as { list?: () => Array<{ path?: unknown }> } | undefined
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
}

/**
 * Create every enabled chat provider service, wire its dispose lifecycle and
 * register its routes under the plugin's `/plugins/dsh-agent-delegation`
 * namespace. Returns the ids that were registered (for diagnostics/tests).
 */
export function registerChatProviders(
  ctx: unknown,
  settings: Config,
  logger?: CodexLoggerLike,
): string[] {
  const pluginCtx = ctx as {
    inject?: unknown
    effect?: (callback: () => unknown) => unknown
  }
  if (typeof pluginCtx.inject !== 'function') return []
  const resolveWorkspace = (): string | undefined => resolveDshWorkspace(ctx)
  const registered: string[] = []
  for (const provider of CHAT_PROVIDERS) {
    if (!provider.enabled(settings)) continue
    const service = provider.create(settings, resolveWorkspace, logger)
    if (typeof pluginCtx.effect === 'function') {
      pluginCtx.effect(() => () => { void service.dispose() })
    }
    provider.registerRoutes(ctx, service, logger)
    registered.push(provider.id)
  }
  return registered
}
