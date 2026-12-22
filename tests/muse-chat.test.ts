import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { MuseChatService, type MuseChatSnapshot } from '../src/index.js'
import { cleanupTempDirs, tempDir } from './helpers.js'

class AsyncQueue<T> implements AsyncIterableIterator<T> {
  private values: T[] = []
  private waiters: Array<(result: IteratorResult<T>) => void> = []
  private ended = false
  push(value: T): void {
    const waiter = this.waiters.shift()
    if (waiter !== undefined) waiter({ value, done: false })
    else this.values.push(value)
  }
  end(): void {
    this.ended = true
    for (const waiter of this.waiters.splice(0)) waiter({ value: undefined as unknown as T, done: true })
  }
  [Symbol.asyncIterator](): AsyncIterableIterator<T> { return this }
  next(): Promise<IteratorResult<T>> {
    if (this.values.length > 0) return Promise.resolve({ value: this.values.shift()!, done: false })
    if (this.ended) return Promise.resolve({ value: undefined as unknown as T, done: true })
    return new Promise(resolve => this.waiters.push(resolve))
  }
  return(): Promise<IteratorResult<T>> {
    this.ended = true
    return Promise.resolve({ value: undefined as unknown as T, done: true })
  }
}

function sleep(ms: number): Promise<void> { return new Promise(resolve => setTimeout(resolve, ms)) }

class FakeMuse {
  models = [
    {
      modelId: 'muse-a', displayLabel: 'Muse A', description: 'Default Muse model', isDefault: true, providerId: 'meta', profileId: null,
      defaultReasoningEffort: 'medium', contextLimit: 200_000,
      reasoningEffortVariants: [{ tier: 'medium', description: 'medium' }, { tier: 'high', description: 'high' }],
    },
    {
      modelId: 'muse-b', displayLabel: 'Muse B', description: 'Second Muse model', isDefault: false, providerId: 'meta', profileId: null,
      defaultReasoningEffort: 'high', contextLimit: 100_000,
      reasoningEffortVariants: [{ tier: 'low', description: 'low' }, { tier: 'high', description: 'high' }],
    },
  ]
  usage: any = {
    tier: 'Pro',
    observedAtMs: Date.now(),
    window: { usedPercent: 10, windowDurationMins: 300, resetsAtMs: Date.now() + 3_600_000 },
    weekly: { usedPercent: 20, resetsAtMs: Date.now() + 3 * 86_400_000 },
  }
  usageError: Error | undefined
  sessions = new Map<string, any>()
  approvalHandler: ((request: any) => Promise<{ choiceId: string }>) | undefined
  approvalRequests: any[] = []
  approvalDecisions: string[] = []
  modelSelections: any[] = []
  efforts: string[] = []
  approvalModes: string[] = []
  listModelsCalls = 0
  private sessionCounter = 0
  private turnCounter = 0

  seedSession(overrides: Record<string, any> = {}): any {
    this.sessionCounter += 1
    const sessionId = `muse-session-${this.sessionCounter}`
    const session: any = {
      sessionId, workspaceRoot: undefined, modelId: null, name: undefined, title: undefined, firstUserPrompt: undefined,
      itemsById: new Map<string, any>(), lastTurn: undefined, onApprovalError: undefined,
      onApproval: (handler: (request: any) => Promise<{ choiceId: string }>) => { this.approvalHandler = handler },
      setModel: async (selection: any) => { this.modelSelections.push(selection); session.modelId = selection.modelId; return {} },
      setReasoningEffort: async (effort: string) => { this.efforts.push(effort); return {} },
      setApprovalMode: async (mode: string) => { this.approvalModes.push(mode); return {} },
      leave: async () => ({}),
      sendUserTurn: async (options: any) => this.startTurn(session, options),
      ...overrides,
    }
    this.sessions.set(sessionId, session)
    return session
  }

  private startTurn(session: any, options: any): any {
    this.turnCounter += 1
    const turnId = `muse-turn-${this.turnCounter}`
    const itemQueue = new AsyncQueue<any>()
    const deltaQueue = new AsyncQueue<any>()
    const prompt = (Array.isArray(options.input) ? options.input : []).map((part: any) => String(part?.text ?? '')).join('')
    let resolveCompleted!: (value: unknown) => void
    const completed = new Promise(resolve => { resolveCompleted = resolve })
    let interruptResolve: (() => void) | undefined
    const interrupted = new Promise<void>(resolve => { interruptResolve = resolve })
    let cancelled = false
    const turn: any = {
      turnId,
      items: () => itemQueue,
      deltas: () => deltaQueue,
      completed,
      interrupt: async () => {
        cancelled = true
        interruptResolve?.()
        return {}
      },
    }
    const pushItem = (raw: any): void => {
      raw.turnId = turnId
      raw.revision = (raw.revision ?? 0) + 1
      session.itemsById.set(raw.itemId, { ...raw })
      itemQueue.push({ ...raw })
    }
    const pushDelta = (itemId: string, delta: string, field?: string): void => {
      deltaQueue.push({ itemId, delta, ...(field === undefined ? {} : { field }), sessionId: session.sessionId })
    }
    const finish = (outcome: unknown, status: string): void => {
      itemQueue.end()
      deltaQueue.end()
      session.lastTurn = { turnId, terminal: status === 'failed' ? 'failed' : status === 'cancelled' ? 'cancelled' : 'completed' }
      resolveCompleted(outcome)
    }
    const run = async (): Promise<void> => {
      await sleep(5)
      pushItem({ itemId: `u-${turnId}`, kind: 'userMessage', text: prompt, status: 'completed' })
      if (prompt.includes('APPROVE')) {
        const toolId = `tool-${turnId}`
        pushItem({ itemId: toolId, kind: 'toolCall', tool: 'shell', commandText: 'Set-Content C:\\outside\\x.txt', status: 'inProgress', visibleOutput: '' })
        const request = {
          approvalId: `approval-${turnId}`, sessionId: session.sessionId, turnId, itemId: toolId, toolName: 'shell',
          rawArgs: '{"command":"Set-Content C:\\\\outside\\\\x.txt"}', protectedWrite: false, judgeEscalated: false,
          availableChoices: [
            { choiceId: 'allow_once', label: '允许一次', decision: 'approved', scope: 'once' },
            { choiceId: 'allow_session', label: '本会话允许', decision: 'approvedForSession', scope: 'session' },
            { choiceId: 'deny', label: '拒绝', decision: 'denied', scope: 'once' },
          ],
        }
        this.approvalRequests.push(request)
        const decision = await this.approvalHandler!(request)
        this.approvalDecisions.push(decision.choiceId)
        const accepted = decision.choiceId.startsWith('allow')
        pushItem({ itemId: toolId, kind: 'toolCall', tool: 'shell', commandText: 'Set-Content C:\\outside\\x.txt', status: 'completed', visibleOutput: accepted ? 'written' : 'denied', exitCode: accepted ? 0 : 1 })
        pushItem({ itemId: `a-${turnId}`, kind: 'agentMessage', messagePhase: 'finalAnswer', text: accepted ? 'Approved and done' : 'Not approved', status: 'completed' })
        finish({ kind: 'completed', params: { terminal: 'completed', usage: { inputTokens: 20, outputTokens: 8, cachedTokens: 4 } } }, 'completed')
        return
      }
      if (prompt.includes('SLOW')) {
        pushItem({ itemId: `a-${turnId}`, kind: 'agentMessage', messagePhase: 'finalAnswer', text: 'working', status: 'inProgress' })
        await interrupted
        pushItem({ itemId: `a-${turnId}`, kind: 'agentMessage', messagePhase: 'finalAnswer', text: 'working', status: 'cancelled' })
        finish({ kind: 'completed', params: { terminal: 'cancelled' } }, 'cancelled')
        return
      }
      if (prompt.includes('REASON')) {
        pushItem({ itemId: `r-${turnId}`, kind: 'reasoning', summary: [], status: 'inProgress' })
        pushDelta(`r-${turnId}`, 'Let me think. ', 'summary')
        pushItem({ itemId: `r-${turnId}`, kind: 'reasoning', summary: ['Let me think. '], status: 'completed' })
      }
      const answer = prompt.includes('PING') ? 'PONG' : `ECHO:${prompt}`
      const agentId = `a-${turnId}`
      pushItem({ itemId: agentId, kind: 'agentMessage', messagePhase: 'finalAnswer', text: '', status: 'inProgress' })
      const midpoint = Math.ceil(answer.length / 2)
      pushDelta(agentId, answer.slice(0, midpoint))
      await sleep(20)
      if (cancelled) return
      pushDelta(agentId, answer.slice(midpoint))
      pushItem({ itemId: agentId, kind: 'agentMessage', messagePhase: 'finalAnswer', text: answer, status: 'completed' })
      finish({ kind: 'completed', params: { terminal: 'completed', usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 2 } } }, 'completed')
    }
    void run().catch((error) => {
      finish({ kind: 'completed', params: { terminal: 'failed', error: { message: String(error?.message ?? error) } } }, 'failed')
    })
    return turn
  }

  get client(): any {
    return {
      closed: undefined,
      startSession: async (options: any) => {
        const session = this.seedSession({
          workspaceRoot: options.workspaceRoot, modelId: options.modelId ?? null,
          firstUserPrompt: undefined, name: undefined, title: undefined,
        })
        return session
      },
      resumeSession: async ({ sessionId }: { sessionId: string }) => {
        const session = this.sessions.get(sessionId)
        if (session === undefined) throw new Error(`unknown session ${sessionId}`)
        return { session, history: { items: [...session.itemsById.values()] }, lastTurn: session.lastTurn }
      },
      listModels: async () => { this.listModelsCalls += 1; return { models: this.models } },
      listSessions: async ({ workspaceRoot }: { workspaceRoot?: string } = {}) => ({
        sessions: [...this.sessions.values()]
          .filter(session => workspaceRoot === undefined || session.workspaceRoot === workspaceRoot)
          .map(session => ({
            sessionId: session.sessionId,
            name: session.name, title: session.title, firstUserPrompt: session.firstUserPrompt,
            modelId: session.modelId, updatedAt: new Date().toISOString(), activeTurnId: null, workspaceRoot: session.workspaceRoot,
          })),
      }),
      readUsage: async () => {
        if (this.usageError !== undefined) throw this.usageError
        return { usage: this.usage }
      },
      close: async () => undefined,
    }
  }
}

const services: MuseChatService[] = []
afterEach(async () => {
  for (const service of services.splice(0)) {
    try { await service.dispose() } catch { /* already gone */ }
  }
})
afterAll(() => { cleanupTempDirs() })

function createService(fake: FakeMuse, options: { stateFile?: string; workspace?: string; broadcastMs?: number } = {}): MuseChatService {
  const workspace = options.workspace ?? tempDir('ad-muse-ws-')
  const service = new MuseChatService({
    defaultWorkspace: workspace,
    stateFile: options.stateFile ?? join(tempDir('ad-muse-state-'), 'state.json'),
    broadcastMs: options.broadcastMs ?? 5,
    createClient: async () => fake.client,
    logger: {},
  })
  services.push(service)
  return service
}

async function waitFor(predicate: () => boolean, timeoutMs = 6_000, label = 'condition'): Promise<void> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return
    await sleep(15)
  }
  throw new Error(`timed out waiting for ${label}`)
}

function lastTurn(snapshot: MuseChatSnapshot): MuseChatSnapshot['turns'][number] {
  const turn = snapshot.turns[snapshot.turns.length - 1]
  if (turn === undefined) throw new Error('snapshot has no turns')
  return turn
}

describe('MuseChatService ready state', () => {
  it('loads models, subscription usage, settings defaults and sessions', async () => {
    const fake = new FakeMuse()
    const workspace = tempDir('ad-muse-ready-')
    const session = fake.seedSession({ workspaceRoot: workspace, firstUserPrompt: 'older session', name: 'Old thread', modelId: 'muse-a', updatedAt: new Date().toISOString() })
    const service = createService(fake, { workspace })
    await service.ensureReady()
    const snapshot = service.getSnapshot()
    expect(snapshot.phase).toBe('ready')
    expect(snapshot.ready).toBe(true)
    expect(snapshot.models.map(model => model.id)).toEqual(['muse-a', 'muse-b'])
    expect(snapshot.models[0]).toMatchObject({ id: 'muse-a', displayName: 'Muse A', isDefault: true, defaultEffort: 'medium' })
    expect(snapshot.settings).toMatchObject({ workspace, model: 'muse-a', effort: 'medium', approvalPolicy: 'onRequest' })
    expect(snapshot.account).toEqual({ type: 'muse', email: null, planType: 'Pro' })
    expect(snapshot.rateLimits).toMatchObject({
      planType: 'Pro',
      primary: { usedPercent: 10, windowDurationMins: 300 },
      secondary: { usedPercent: 20, windowDurationMins: 10080 },
    })
    expect(snapshot.threads.map(thread => thread.id)).toContain(session.sessionId)
    expect(snapshot.threads.find(thread => thread.id === session.sessionId)).toMatchObject({ name: 'Old thread', preview: 'older session' })
    expect(snapshot.activeThreadId).toBeNull()
    expect(snapshot.warnings).toEqual([])
    expect(fake.listModelsCalls).toBe(1)
  })
})

describe('MuseChatService turns', () => {
  it('streams a multi-turn Muse session with text, reasoning and usage', async () => {
    const fake = new FakeMuse()
    const service = createService(fake)
    const snapshots: MuseChatSnapshot[] = []
    service.subscribe(snapshot => snapshots.push(snapshot))
    await service.ensureReady()
    const { threadId, turnId } = await service.send('PING please')
    expect(threadId).toMatch(/^muse-session-/)
    expect(turnId).toMatch(/^muse-turn-/)
    expect(service.getSnapshot().busy).toBe(true)
    await waitFor(() => {
      const snapshot = service.getSnapshot()
      return !snapshot.busy && snapshot.turns.length === 1 && lastTurn(snapshot).status === 'completed'
    }, 6_000, 'muse turn completion')
    let snapshot = service.getSnapshot()
    const turn = lastTurn(snapshot)
    expect(turn.items.map(item => item.type)).toEqual(['userMessage', 'agentMessage'])
    expect(turn.items[1]).toMatchObject({ type: 'agentMessage', phase: 'final_answer', text: 'PONG' })
    expect(turn.items[0]).toMatchObject({ type: 'userMessage' })
    expect(snapshot.tokenUsage).toMatchObject({ totalTokens: 15, inputTokens: 10, outputTokens: 5, cachedInputTokens: 2, contextWindow: 200_000 })
    expect(snapshot.activeThreadId).toBe(threadId)
    expect(snapshot.threads.map(thread => thread.id)).toContain(threadId)
    expect(fake.modelSelections.at(-1)).toMatchObject({ modelId: 'muse-a', providerId: 'meta' })
    expect(fake.efforts.at(-1)).toBe('medium')
    expect(fake.approvalModes.at(-1)).toBe('onRequest')
    // Streaming: at least one broadcast showed a partial answer before completion.
    const sawPartial = snapshots.some(value => value.turns.some(entry => entry.items.some(item =>
      item.type === 'agentMessage' && typeof item.text === 'string' && item.text.length > 0 && item.text !== 'PONG')))
    expect(sawPartial).toBe(true)

    // A second prompt reuses the same Muse session and appends a turn.
    await service.send('second PING')
    await waitFor(() => {
      const value = service.getSnapshot()
      return !value.busy && value.turns.length === 2 && lastTurn(value).status === 'completed'
    }, 6_000, 'second muse turn')
    snapshot = service.getSnapshot()
    expect(snapshot.activeThreadId).toBe(threadId)
    expect(fake.sessions.size).toBe(1)
    expect(snapshot.turns).toHaveLength(2)
  })

  it('renders streamed reasoning summaries as a reasoning item', async () => {
    const fake = new FakeMuse()
    const service = createService(fake)
    await service.ensureReady()
    await service.send('REASON about this')
    await waitFor(() => {
      const snapshot = service.getSnapshot()
      return !snapshot.busy && snapshot.turns.length === 1 && lastTurn(snapshot).status === 'completed'
    }, 6_000, 'reasoning turn')
    const reasoning = lastTurn(service.getSnapshot()).items.find(item => item.type === 'reasoning')
    expect(reasoning).toBeDefined()
    expect((reasoning as { summary?: string[] }).summary?.[0]).toContain('Let me think.')
  })

  it('interrupts a running Muse turn', async () => {
    const fake = new FakeMuse()
    const service = createService(fake)
    await service.ensureReady()
    await service.send('SLOW task')
    await waitFor(() => service.getSnapshot().busy && service.getSnapshot().turns.length === 1, 4_000, 'slow muse turn')
    await service.interrupt()
    await waitFor(() => !service.getSnapshot().busy, 4_000, 'interrupted muse turn')
    expect(lastTurn(service.getSnapshot()).status).toBe('interrupted')
  })
})

describe('MuseChatService approvals', () => {
  it('exposes Muse approval choices and submits the user-chosen choiceId', async () => {
    const fake = new FakeMuse()
    const service = createService(fake)
    await service.ensureReady()
    await service.send('APPROVE this tool')
    await waitFor(() => service.getSnapshot().approvals.length === 1, 6_000, 'muse approval request')
    const approval = service.getSnapshot().approvals[0]!
    expect(approval.kind).toBe('command')
    expect(approval.title).toContain('Muse 请求')
    expect(approval.command).toContain('Set-Content')
    expect(approval.choices.map(choice => choice.label)).toEqual(['允许一次', '本会话允许', '拒绝'])
    expect(fake.approvalRequests).toHaveLength(1)
    expect(service.getSnapshot().busy).toBe(true)
    const allow = approval.choices.find(choice => choice.label === '允许一次')!
    await service.answerApproval(approval.id, allow.id)
    await waitFor(() => fake.approvalDecisions.length === 1, 2_000, 'approval decision submission')
    expect(fake.approvalDecisions).toEqual(['allow_once'])
    await waitFor(() => {
      const snapshot = service.getSnapshot()
      return !snapshot.busy && lastTurn(snapshot).status === 'completed'
    }, 6_000, 'muse approval turn')
    const snapshot = service.getSnapshot()
    expect(snapshot.approvals).toEqual([])
    const tool = lastTurn(snapshot).items.find(item => item.type === 'commandExecution')
    expect(tool).toMatchObject({ status: 'completed', exitCode: 0 })
    expect(String(tool?.aggregatedOutput)).toContain('written')
  })

  it('rejects stale or invalid approval ids', async () => {
    const fake = new FakeMuse()
    const service = createService(fake)
    await service.ensureReady()
    await expect(service.answerApproval('missing', '0')).rejects.toThrow(/已处理或已过期/)
  })
})

describe('MuseChatService sessions and settings', () => {
  it('supports newThread and selecting an earlier Muse session with history', async () => {
    const fake = new FakeMuse()
    const service = createService(fake)
    await service.ensureReady()
    await service.send('PING')
    await waitFor(() => {
      const snapshot = service.getSnapshot()
      return !snapshot.busy && snapshot.turns.length === 1 && lastTurn(snapshot).status === 'completed'
    }, 6_000, 'first muse turn')
    const firstId = service.getSnapshot().activeThreadId!
    await service.newThread()
    expect(service.getSnapshot().activeThreadId).toBeNull()
    expect(service.getSnapshot().turns).toEqual([])
    await service.send('section PING')
    await waitFor(() => {
      const snapshot = service.getSnapshot()
      return !snapshot.busy && snapshot.turns.length === 1 && lastTurn(snapshot).status === 'completed'
    }, 6_000, 'second session turn')
    const secondId = service.getSnapshot().activeThreadId!
    expect(secondId).not.toBe(firstId)
    await service.selectThread(firstId)
    const snapshot = service.getSnapshot()
    expect(snapshot.activeThreadId).toBe(firstId)
    expect(snapshot.turns).toHaveLength(1)
    expect(lastTurn(snapshot).items.some(item => item.type === 'agentMessage' && item.text === 'PONG')).toBe(true)
  })

  it('validates and applies model, effort, approval mode and workspace settings', async () => {
    const fake = new FakeMuse()
    const service = createService(fake)
    await service.ensureReady()
    const updated = await service.saveSettings({ model: 'muse-b', effort: 'high', approvalPolicy: 'allowAll' })
    expect(updated.settings).toMatchObject({ model: 'muse-b', effort: 'high', approvalPolicy: 'allowAll' })
    await expect(service.saveSettings({ model: 'nope' })).rejects.toThrow(/未知/)
    await expect(service.saveSettings({ effort: 'ultra' })).rejects.toThrow(/不支持/)
    await expect(service.saveSettings({ approvalPolicy: 'weird' as never })).rejects.toThrow(/无效/)
    await expect(service.saveSettings({ workspace: join(tempDir(), 'missing') })).rejects.toThrow(/不存在/)
    await service.send('PING')
    await waitFor(() => !service.getSnapshot().busy && service.getSnapshot().turns.length === 1, 6_000, 'muse turn')
    expect(fake.modelSelections.at(-1)).toMatchObject({ modelId: 'muse-b', providerId: 'meta' })
    expect(fake.efforts.at(-1)).toBe('high')
    expect(fake.approvalModes.at(-1)).toBe('allowAll')
    const nextWorkspace = tempDir('ad-muse-next-')
    const switched = await service.saveSettings({ workspace: nextWorkspace })
    expect(switched.settings.workspace).toBe(nextWorkspace)
    expect(switched.activeThreadId).toBeNull()
    expect(switched.turns).toEqual([])
  })

  it('reports usage errors without failing the service and persists the active session across restarts', async () => {
    const fake = new FakeMuse()
    fake.usageError = new Error('usage unavailable')
    const dir = tempDir('ad-muse-persist-')
    const workspace = tempDir('ad-muse-persist-ws-')
    const stateFile = join(dir, 'state.json')
    const first = createService(fake, { stateFile, workspace })
    await first.ensureReady()
    let snapshot = first.getSnapshot()
    expect(snapshot.ready).toBe(true)
    expect(snapshot.rateLimits).toBeNull()
    expect(snapshot.rateLimitError).toContain('usage unavailable')
    await first.send('PING')
    await waitFor(() => !first.getSnapshot().busy && first.getSnapshot().turns.length === 1, 6_000, 'persist muse turn')
    const sessionId = first.getSnapshot().activeThreadId!
    await first.dispose()
    services.splice(services.indexOf(first), 1)

    fake.usageError = undefined
    const second = createService(fake, { stateFile, workspace })
    await second.ensureReady()
    snapshot = second.getSnapshot()
    expect(snapshot.activeThreadId).toBe(sessionId)
    expect(snapshot.turns).toHaveLength(1)
    expect(snapshot.rateLimits).not.toBeNull()
    expect(snapshot.threads.map(thread => thread.id)).toContain(sessionId)
  })
})
