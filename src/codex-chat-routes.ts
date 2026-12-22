import type { IncomingMessage, ServerResponse } from 'node:http'
import type { CodexLoggerLike } from './codex-appserver.js'

/** Plugin-owned loopback HTTP surfaces for the Codex and Muse chat pages. */
export const CODEX_CHAT_ROUTE_BASE = '/plugins/dsh-agent-delegation'
export const MUSE_CHAT_ROUTE_BASE = '/plugins/dsh-agent-delegation/muse'
export const CODEX_CHAT_ROUTES = {
  state: `${CODEX_CHAT_ROUTE_BASE}/state`,
  events: `${CODEX_CHAT_ROUTE_BASE}/events`,
  action: `${CODEX_CHAT_ROUTE_BASE}/action`,
} as const
export const MUSE_CHAT_ROUTES = {
  state: `${MUSE_CHAT_ROUTE_BASE}/state`,
  events: `${MUSE_CHAT_ROUTE_BASE}/events`,
  action: `${MUSE_CHAT_ROUTE_BASE}/action`,
} as const

const MAX_BODY = 1_000_000

interface WebServerLike {
  register(route: {
    kind: 'exact' | 'prefix'
    path: string
    auth?: 'required' | 'anonymous' | 'deny'
    handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>
    resource?: never
  }): () => void
  getOrigin?: () => string | undefined
}

interface InjectedWebContext {
  webServer?: WebServerLike
  effect?: (callback: () => unknown, label?: string) => unknown
}

interface PluginContextLike {
  inject?: (deps: string[], callback: (ctx: InjectedWebContext) => void) => unknown
  effect?: (callback: () => unknown, label?: string) => unknown
}

/** Structural surface every chat host service (Codex, Muse) provides to the routes. */
export interface ChatRouteServiceLike {
  getSnapshot(): unknown
  ensureReady(): Promise<void>
  subscribe(listener: (snapshot: any) => void): () => void
  refresh(): Promise<unknown>
  saveSettings(patch: Record<string, unknown>): Promise<unknown>
  newThread(): Promise<unknown>
  selectThread(threadId: string): Promise<unknown>
  send(text: string): Promise<unknown>
  interrupt(): Promise<unknown>
  answerApproval(id: string, choiceId: string): Promise<unknown>
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isLoopback(req: IncomingMessage): boolean {
  const address = req.socket?.remoteAddress ?? ''
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

function normalizeOrigin(value: string): string {
  return value.replace(/\/+$/, '').toLowerCase()
}

function sameOrigin(origin: string, expected: string): boolean {
  if (normalizeOrigin(origin) === normalizeOrigin(expected)) return true
  try {
    const originUrl = new URL(origin)
    const expectedUrl = new URL(expected)
    return originUrl.protocol === expectedUrl.protocol
      && originUrl.hostname === expectedUrl.hostname
      && originUrl.port === expectedUrl.port
  } catch {
    return false
  }
}

class BodyTooLargeError extends Error {}

function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer | string) => {
      const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      size += buffer.length
      if (size > MAX_BODY) {
        reject(new BodyTooLargeError('request body too large'))
        req.destroy()
        return
      }
      chunks.push(buffer)
    })
    req.on('end', () => {
      if (chunks.length === 0) { resolve({}); return }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          reject(new Error('request body must be a JSON object'))
          return
        }
        resolve(parsed as Record<string, unknown>)
      } catch {
        reject(new Error('invalid JSON body'))
      }
    })
    req.on('error', reject)
  })
}

/**
 * Register state/events/action routes for one chat provider when the profile
 * has a webServer. All routes are loopback-only, require the same-origin page,
 * and POSTs must carry the plugin's own header in addition to JSON content type.
 */
export function registerChatRoutes(
  ctx: unknown,
  service: ChatRouteServiceLike,
  options: { basePath: string; label: string; logger?: CodexLoggerLike },
): void {
  const pluginCtx = ctx as PluginContextLike
  if (typeof pluginCtx.inject !== 'function') return
  const routes = {
    state: `${options.basePath}/state`,
    events: `${options.basePath}/events`,
    action: `${options.basePath}/action`,
  }
  pluginCtx.inject(['webServer'], (webCtx) => {
    const webServer = webCtx.webServer
    if (webServer === undefined || typeof webServer.register !== 'function') return
    const clients = new Set<ServerResponse>()

    const guard = (req: IncomingMessage, res: ServerResponse, method: 'GET' | 'POST'): boolean => {
      if (!isLoopback(req)) {
        sendJson(res, 403, { ok: false, error: 'loopback only' })
        return false
      }
      if (req.method !== method) {
        sendJson(res, 405, { ok: false, error: 'method not allowed' })
        return false
      }
      const site = String(req.headers['sec-fetch-site'] ?? '')
      if (site === 'cross-site') {
        sendJson(res, 403, { ok: false, error: 'cross-site request refused' })
        return false
      }
      const origin = req.headers.origin
      if (typeof origin === 'string' && origin.length > 0) {
        let expected: string | undefined
        try {
          const value = webServer.getOrigin?.()
          expected = typeof value === 'string' ? value : undefined
        } catch {
          expected = undefined
        }
        if (expected === undefined) {
          try {
            const parsed = new URL(origin)
            expected = `${parsed.protocol}//${req.headers.host ?? parsed.host}`
          } catch {
            expected = undefined
          }
        }
        if (expected !== undefined && !sameOrigin(origin, expected)) {
          sendJson(res, 403, { ok: false, error: 'origin refused' })
          return false
        }
      }
      if (method === 'POST') {
        const type = String(req.headers['content-type'] ?? '').toLowerCase()
        if (!type.startsWith('application/json')) {
          sendJson(res, 415, { ok: false, error: 'content-type must be application/json' })
          return false
        }
        if (req.headers['x-dsh-agent-delegation'] !== '1') {
          sendJson(res, 403, { ok: false, error: 'missing x-dsh-agent-delegation header' })
          return false
        }
      }
      return true
    }

    const register = (path: string, label: string, handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>): void => {
      // No `auth` override: DSH's default `required` policy authenticates the
      // browser/desktop Peer before any of these handlers run.
      const disposer = webServer.register({ kind: 'exact', path, handler })
      webCtx.effect?.(() => disposer, label)
    }

    register(routes.state, `agent-delegation ${options.label} state`, (req, res) => {
      if (!guard(req, res, 'GET')) return
      void service.ensureReady().catch(() => undefined)
      sendJson(res, 200, { ok: true, snapshot: service.getSnapshot() })
    })

    register(routes.events, `agent-delegation ${options.label} events`, (req, res) => {
      if (!guard(req, res, 'GET')) return
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      })
      res.write(': agent-delegation\n\n')
      clients.add(res)
      const send = (snapshot: unknown): void => {
        try { res.write(`data: ${JSON.stringify(snapshot)}\n\n`) } catch { clients.delete(res) }
      }
      send(service.getSnapshot())
      const unsubscribe = service.subscribe(send)
      const keepAlive = setInterval(() => {
        try { res.write(': ping\n\n') } catch { /* closed */ }
      }, 15_000)
      keepAlive.unref?.()
      const drop = (): void => {
        clearInterval(keepAlive)
        unsubscribe()
        clients.delete(res)
      }
      req.on('close', drop)
      res.on('close', drop)
      void service.ensureReady().catch(() => undefined)
    })

    register(routes.action, `agent-delegation ${options.label} action`, async (req, res) => {
      if (!guard(req, res, 'POST')) return
      try {
        const body = await readJson(req)
        const action = typeof body.action === 'string' ? body.action : ''
        let snapshot: unknown
        switch (action) {
          case 'refresh':
            snapshot = await service.refresh()
            break
          case 'saveSettings': {
            const raw = typeof body.settings === 'object' && body.settings !== null ? body.settings as Record<string, unknown> : {}
            const patch: Record<string, unknown> = {}
            if (typeof raw.workspace === 'string') patch.workspace = raw.workspace
            if (typeof raw.model === 'string') patch.model = raw.model
            if (typeof raw.effort === 'string') patch.effort = raw.effort
            if (typeof raw.approvalPolicy === 'string') patch.approvalPolicy = raw.approvalPolicy
            if (typeof raw.sandbox === 'string') patch.sandbox = raw.sandbox
            snapshot = await service.saveSettings(patch)
            break
          }
          case 'newThread':
            snapshot = await service.newThread()
            break
          case 'selectThread':
            snapshot = await service.selectThread(String(body.threadId ?? ''))
            break
          case 'send':
            await service.send(String(body.text ?? ''))
            snapshot = service.getSnapshot()
            break
          case 'interrupt':
            snapshot = await service.interrupt()
            break
          case 'approval':
            snapshot = await service.answerApproval(String(body.id ?? ''), String(body.choiceId ?? ''))
            break
          default:
            sendJson(res, 400, { ok: false, error: `未知操作：${action || '(empty)'}`, snapshot: service.getSnapshot() })
            return
        }
        sendJson(res, 200, { ok: true, snapshot })
      } catch (error) {
        const status = error instanceof BodyTooLargeError ? 413 : 400
        sendJson(res, status, { ok: false, error: describe(error), snapshot: service.getSnapshot() })
      }
    })

    webCtx.effect?.(() => () => {
      for (const client of clients) {
        try { client.end() } catch { /* ignore */ }
      }
      clients.clear()
    }, `agent-delegation ${options.label} clients`)
    options.logger?.info?.(`agent-delegation: ${options.label} chat routes registered`)
  })
}

export function registerCodexChatRoutes(ctx: unknown, service: ChatRouteServiceLike, logger?: CodexLoggerLike): void {
  registerChatRoutes(ctx, service, { basePath: CODEX_CHAT_ROUTE_BASE, label: 'Codex', ...(logger === undefined ? {} : { logger }) })
}

export function registerMuseChatRoutes(ctx: unknown, service: ChatRouteServiceLike, logger?: CodexLoggerLike): void {
  registerChatRoutes(ctx, service, { basePath: MUSE_CHAT_ROUTE_BASE, label: 'Muse', ...(logger === undefined ? {} : { logger }) })
}

export { describe as describeError }
