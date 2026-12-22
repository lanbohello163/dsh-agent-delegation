import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { registerCodexChatRoutes, CODEX_CHAT_ROUTES } from '../src/codex-chat-routes.js'

class FakeResponse extends EventEmitter {
  status = 0
  headers: Record<string, unknown> = {}
  chunks: string[] = []
  ended = false
  writeHead(status: number, headers?: Record<string, unknown>): this {
    this.status = status
    if (headers !== undefined) this.headers = headers
    return this
  }
  write(chunk: unknown): boolean {
    this.chunks.push(String(chunk))
    return true
  }
  end(chunk?: unknown): this {
    if (typeof chunk === 'string') this.chunks.push(chunk)
    this.ended = true
    this.emit('close')
    return this
  }
  body(): string { return this.chunks.join('') }
  json(): Record<string, any> { return JSON.parse(this.body()) as Record<string, any> }
}

function fakeRequest(options: { method: string; headers?: Record<string, string>; body?: unknown; remote?: string }): any {
  const body = options.body === undefined ? undefined : Buffer.from(JSON.stringify(options.body))
  const req = Readable.from(body === undefined ? [] : [body]) as any
  req.method = options.method
  req.headers = { host: '127.0.0.1:54914', ...(options.headers ?? {}) }
  req.socket = { remoteAddress: options.remote ?? '127.0.0.1' }
  return req
}

interface StubCall { name: string; args: unknown[] }

function makeHarness() {
  const routes = new Map<string, (req: any, res: any) => any>()
  const disposers: Array<() => void> = []
  const calls: StubCall[] = []
  const listeners = new Set<(snapshot: any) => void>()
  let snapshot: Record<string, any> = { revision: 1, phase: 'idle', ready: false, busy: false, turns: [], approvals: [], warnings: [] }
  let ensureCalls = 0

  const service: any = {
    getSnapshot: () => snapshot,
    ensureReady: async () => { ensureCalls += 1 },
    subscribe: (listener: (value: any) => void) => { listeners.add(listener); return () => listeners.delete(listener) },
    refresh: async () => { calls.push({ name: 'refresh', args: [] }); return snapshot },
    saveSettings: async (patch: unknown) => { calls.push({ name: 'saveSettings', args: [patch] }); return snapshot },
    newThread: async () => { calls.push({ name: 'newThread', args: [] }); return snapshot },
    selectThread: async (id: unknown) => { calls.push({ name: 'selectThread', args: [id] }); return snapshot },
    send: async (text: unknown) => { calls.push({ name: 'send', args: [text] }); return { threadId: 't', turnId: 'u' } },
    interrupt: async () => { calls.push({ name: 'interrupt', args: [] }); return snapshot },
    answerApproval: async (id: unknown, choiceId: unknown) => { calls.push({ name: 'answerApproval', args: [id, choiceId] }); return snapshot },
  }

  const webCtx = {
    webServer: {
      register(route: { path: string; handler: (req: any, res: any) => any }) {
        routes.set(route.path, route.handler)
        return () => { routes.delete(route.path) }
      },
      getOrigin: () => 'http://127.0.0.1:54914',
    },
    effect(callback: () => unknown) {
      const cleanup = callback()
      if (typeof cleanup === 'function') disposers.push(cleanup as () => void)
      return cleanup
    },
  }
  const ctx = {
    inject(deps: string[], callback: (value: typeof webCtx) => void) {
      if (deps.includes('webServer')) callback(webCtx)
    },
    effect(callback: () => unknown) {
      const cleanup = callback()
      if (typeof cleanup === 'function') disposers.push(cleanup as () => void)
      return cleanup
    },
  }
  registerCodexChatRoutes(ctx, service)
  return {
    routes, disposers, calls, listeners,
    service,
    ensureCalls: () => ensureCalls,
    setSnapshot: (value: Record<string, any>) => { snapshot = value },
    emit: (value: Record<string, any>) => { snapshot = value; for (const listener of listeners) listener(value) },
    cleanup: () => { for (const disposer of disposers.splice(0)) disposer() },
  }
}

async function invoke(route: ((req: any, res: any) => any) | undefined, req: any): Promise<FakeResponse> {
  expect(route).toBeTypeOf('function')
  const res = new FakeResponse()
  await route!(req, res)
  return res
}

describe('Codex chat HTTP routes', () => {
  it('registers the state, events and action routes under the plugin prefix', () => {
    const harness = makeHarness()
    expect([...harness.routes.keys()].sort()).toEqual(Object.values(CODEX_CHAT_ROUTES).sort())
    harness.cleanup()
    expect(harness.routes.size).toBe(0)
  })

  it('serves the snapshot over GET and triggers the lazy app-server start', async () => {
    const harness = makeHarness()
    harness.setSnapshot({ revision: 4, phase: 'starting', ready: false, busy: false })
    const res = await invoke(harness.routes.get(CODEX_CHAT_ROUTES.state), fakeRequest({
      method: 'GET', headers: { 'sec-fetch-site': 'same-origin', origin: 'http://127.0.0.1:54914' },
    }))
    expect(res.status).toBe(200)
    expect(res.json()).toEqual({ ok: true, snapshot: { revision: 4, phase: 'starting', ready: false, busy: false } })
    expect(harness.ensureCalls()).toBe(1)
  })

  it('enforces loopback, same-origin, method and mutation-header guards', async () => {
    const harness = makeHarness()
    const stateRoute = harness.routes.get(CODEX_CHAT_ROUTES.state)
    const actionRoute = harness.routes.get(CODEX_CHAT_ROUTES.action)

    let res = await invoke(stateRoute, fakeRequest({ method: 'GET', remote: '10.0.0.8' }))
    expect(res.status).toBe(403)

    res = await invoke(stateRoute, fakeRequest({ method: 'POST', headers: { 'content-type': 'application/json', 'x-dsh-agent-delegation': '1' }, body: {} }))
    expect(res.status).toBe(405)

    res = await invoke(stateRoute, fakeRequest({ method: 'GET', headers: { 'sec-fetch-site': 'cross-site' } }))
    expect(res.status).toBe(403)

    res = await invoke(stateRoute, fakeRequest({ method: 'GET', headers: { origin: 'http://evil.example:1234' } }))
    expect(res.status).toBe(403)

    res = await invoke(actionRoute, fakeRequest({ method: 'POST', headers: { 'content-type': 'application/json' }, body: { action: 'refresh' } }))
    expect(res.status).toBe(403)
    expect(res.json().error).toContain('x-dsh-agent-delegation')

    res = await invoke(actionRoute, fakeRequest({ method: 'POST', headers: { 'content-type': 'text/plain', 'x-dsh-agent-delegation': '1' }, body: { action: 'refresh' } }))
    expect(res.status).toBe(415)
  })

  it('dispatches actions and maps errors to ok:false responses', async () => {
    const harness = makeHarness()
    const actionRoute = harness.routes.get(CODEX_CHAT_ROUTES.action)
    const headers = { 'content-type': 'application/json', 'x-dsh-agent-delegation': '1', 'sec-fetch-site': 'same-origin', origin: 'http://127.0.0.1:54914', host: '127.0.0.1:54914' }

    const cases: Array<{ body: unknown; name: string }> = [
      { body: { action: 'refresh' }, name: 'refresh' },
      { body: { action: 'newThread' }, name: 'newThread' },
      { body: { action: 'selectThread', threadId: 'thread-9' }, name: 'selectThread' },
      { body: { action: 'send', text: 'hello' }, name: 'send' },
      { body: { action: 'interrupt' }, name: 'interrupt' },
      { body: { action: 'approval', id: '7', choiceId: 'accept' }, name: 'approval' },
    ]
    for (const entry of cases) {
      const res = await invoke(actionRoute, fakeRequest({ method: 'POST', headers, body: entry.body }))
      expect(res.status).toBe(200)
      expect(res.json().ok).toBe(true)
    }
    expect(harness.calls.map(call => call.name)).toEqual(['refresh', 'newThread', 'selectThread', 'send', 'interrupt', 'answerApproval'])
    expect(harness.calls.find(call => call.name === 'selectThread')?.args).toEqual(['thread-9'])
    expect(harness.calls.find(call => call.name === 'send')?.args).toEqual(['hello'])
    expect(harness.calls.find(call => call.name === 'answerApproval')?.args).toEqual(['7', 'accept'])

    const saveRes = await invoke(actionRoute, fakeRequest({
      method: 'POST', headers,
      body: { action: 'saveSettings', settings: { workspace: 'C:\\work', model: 'm-b', effort: 'high', approvalPolicy: 'never', sandbox: 'read-only', extra: 'ignored' } },
    }))
    expect(saveRes.status).toBe(200)
    expect(harness.calls.find(call => call.name === 'saveSettings')?.args[0]).toEqual({
      workspace: 'C:\\work', model: 'm-b', effort: 'high', approvalPolicy: 'never', sandbox: 'read-only',
    })

    const unknown = await invoke(actionRoute, fakeRequest({ method: 'POST', headers, body: { action: 'nope' } }))
    expect(unknown.status).toBe(400)
    expect(unknown.json().ok).toBe(false)

    harness.service.send = async () => { throw new Error('send exploded') }
    const failed = await invoke(actionRoute, fakeRequest({ method: 'POST', headers, body: { action: 'send', text: 'x' } }))
    expect(failed.status).toBe(400)
    expect(failed.json()).toMatchObject({ ok: false, error: 'send exploded' })
  })

  it('streams SSE snapshots and closes them on cleanup', async () => {
    const harness = makeHarness()
    harness.setSnapshot({ revision: 1, phase: 'ready', ready: true, busy: false })
    const req = fakeRequest({ method: 'GET', headers: { 'sec-fetch-site': 'same-origin' } })
    const res = new FakeResponse()
    harness.routes.get(CODEX_CHAT_ROUTES.events)!(req, res)
    expect(res.status).toBe(200)
    expect(String(res.headers['content-type'])).toContain('text/event-stream')
    expect(res.body()).toContain('"revision":1')
    expect(harness.ensureCalls()).toBe(1)

    harness.emit({ revision: 2, phase: 'ready', ready: true, busy: true, turns: [{ id: 'turn-x', items: [{ id: 'a', type: 'agentMessage', text: 'Hel' }] }] })
    expect(res.body()).toContain('"revision":2')
    expect(res.body()).toContain('"text":"Hel"')

    harness.cleanup()
    expect(res.ended).toBe(true)
  })
})
