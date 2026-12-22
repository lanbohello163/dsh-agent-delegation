import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { CodexChatService, type CodexChatSnapshot } from '../src/index.js'
import { cleanupTempDirs, tempDir } from './helpers.js'

const fakeServer = fileURLToPath(new URL('./fixtures/fake-codex-appserver.mjs', import.meta.url))
const services: CodexChatService[] = []

afterEach(async () => {
  for (const service of services.splice(0)) {
    try { await service.dispose() } catch { /* already gone */ }
  }
})
afterAll(() => { cleanupTempDirs() })

function createService(options: { stateFile?: string; workspace?: string; broadcastMs?: number } = {}): CodexChatService {
  const workspace = options.workspace ?? tempDir('ad-workspace-')
  const service = new CodexChatService({
    codexCommand: fakeServer,
    defaultWorkspace: workspace,
    stateFile: options.stateFile ?? join(tempDir('ad-state-'), 'state.json'),
    broadcastMs: options.broadcastMs ?? 5,
    logger: {},
  })
  services.push(service)
  return service
}

async function waitFor(predicate: () => boolean, timeoutMs = 6_000, label = 'condition'): Promise<void> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return
    await new Promise(resolve => setTimeout(resolve, 15))
  }
  throw new Error(`timed out waiting for ${label}`)
}

function lastTurn(snapshot: CodexChatSnapshot): CodexChatSnapshot['turns'][number] {
  const turn = snapshot.turns[snapshot.turns.length - 1]
  if (turn === undefined) throw new Error('snapshot has no turns')
  return turn
}

function allText(snapshot: CodexChatSnapshot): string {
  return snapshot.turns.flatMap(turn => turn.items).map(item => String(item.text ?? '')).join('\n')
}

describe('CodexChatService ready state', () => {
  it('starts the app-server once, loads account, quota, models and threads, and selects the default model', async () => {
    const service = createService()
    await service.ensureReady()
    const snapshot = service.getSnapshot()
    expect(snapshot.phase).toBe('ready')
    expect(snapshot.ready).toBe(true)
    expect(snapshot.account).toMatchObject({ type: 'chatgpt', email: 'tester@example.com', planType: 'plus' })
    const rateLimits = snapshot.rateLimits as { primary?: { usedPercent?: number; windowDurationMins?: number } }
    expect(rateLimits.primary?.usedPercent).toBe(3)
    expect(rateLimits.primary?.windowDurationMins).toBe(300)
    expect(snapshot.models.map(model => model.id)).toEqual(['m-a', 'm-b'])
    expect(snapshot.models[0]).toMatchObject({ id: 'm-a', displayName: 'Model A', isDefault: true, defaultEffort: 'low' })
    expect(snapshot.settings.model).toBe('m-a')
    expect(snapshot.settings.effort).toBe('low')
    expect(snapshot.settings.approvalPolicy).toBe('on-request')
    expect(snapshot.settings.sandbox).toBe('workspace-write')
    expect(snapshot.threads).toEqual([])
    expect(snapshot.busy).toBe(false)
    expect(snapshot.warnings).toEqual([])
  })
})

describe('CodexChatService turns', () => {
  it('streams a turn and keeps the merged transcript (user, commentary, final, token usage)', async () => {
    const service = createService()
    const snapshots: CodexChatSnapshot[] = []
    service.subscribe(snapshot => snapshots.push(snapshot))
    await service.ensureReady()
    const { threadId, turnId } = await service.send('PING please')
    expect(threadId).toMatch(/^thread-/)
    expect(turnId).toMatch(/^turn-/)
    expect(service.getSnapshot().busy).toBe(true)
    await waitFor(() => {
      const snapshot = service.getSnapshot()
      return snapshot.busy === false && snapshot.turns.length === 1 && lastTurn(snapshot).status === 'completed'
    }, 6_000, 'turn completion')

    const snapshot = service.getSnapshot()
    const turn = lastTurn(snapshot)
    expect(turn.items.map(item => item.type)).toEqual(['userMessage', 'agentMessage', 'agentMessage'])
    expect(String(turn.items[0]!.content && JSON.stringify(turn.items[0]!.content))).toContain('PING please')
    expect(turn.items[1]).toMatchObject({ type: 'agentMessage', phase: 'commentary', text: 'Working on it' })
    expect(turn.items[2]).toMatchObject({ type: 'agentMessage', phase: 'final_answer', text: 'PONG' })
    expect(allText(snapshot)).toContain('PONG')
    expect(snapshot.tokenUsage).toMatchObject({ totalTokens: 100, inputTokens: 80, outputTokens: 20, contextWindow: 1000 })
    expect(snapshot.activeThreadId).toBe(threadId)
    expect(snapshot.thread?.id).toBe(threadId)
    expect(snapshot.threads.map(thread => thread.id)).toContain(threadId)
    expect(snapshot.error).toBeNull()
    expect(snapshot.approvals).toEqual([])

    // Streaming: at least one broadcast showed a partial final answer before completion.
    const sawPartial = snapshots.some(value => value.turns.some(entry => entry.items.some(item =>
      item.type === 'agentMessage' && item.phase === 'final_answer' && typeof item.text === 'string' && item.text.length > 0 && item.text !== 'PONG')))
    expect(sawPartial).toBe(true)

    // A second turn in the same thread reuses it and appends a turn.
    await service.send('second PING')
    await waitFor(() => {
      const value = service.getSnapshot()
      return value.busy === false && value.turns.length === 2 && lastTurn(value).status === 'completed'
    }, 6_000, 'second turn completion')
    expect(service.getSnapshot().activeThreadId).toBe(threadId)
    expect(service.getSnapshot().turns).toHaveLength(2)
    await waitFor(() => {
      const rate = service.getSnapshot().rateLimits as { primary?: { usedPercent?: number } }
      return (rate.primary?.usedPercent ?? 0) > 3
    }, 3_000, 'rate limit refresh')
  })

  it('keeps reasoning summaries streamed as a reasoning item', async () => {
    const service = createService()
    await service.ensureReady()
    await service.send('REASON about this')
    await waitFor(() => {
      const snapshot = service.getSnapshot()
      return snapshot.busy === false && snapshot.turns.length === 1 && lastTurn(snapshot).status === 'completed'
    }, 6_000, 'reasoning turn')
    const reasoning = lastTurn(service.getSnapshot()).items.find(item => item.type === 'reasoning')
    expect(reasoning).toBeDefined()
    expect((reasoning as { summary?: string[] }).summary?.[0]).toBe('Let me think. Then answer.')
  })
})

describe('CodexChatService approvals', () => {
  it('shows a command approval, accepts it, and merges the completed command into the transcript', async () => {
    const service = createService()
    await service.ensureReady()
    await service.send('APPROVE this command')
    await waitFor(() => service.getSnapshot().approvals.length === 1, 6_000, 'approval request')
    const approval = service.getSnapshot().approvals[0]!
    expect(approval.kind).toBe('command')
    expect(approval.command).toContain('Set-Content')
    expect(approval.reason).toContain('沙箱')
    expect(approval.choices.map(choice => choice.id)).toEqual(['accept', 'acceptForSession', 'decline', 'cancel'])
    expect(service.getSnapshot().busy).toBe(true)
    expect(lastTurn(service.getSnapshot()).items.some(item => item.type === 'commandExecution')).toBe(true)

    await service.answerApproval(approval.id, 'accept')
    expect(service.getSnapshot().approvals).toEqual([])
    await waitFor(() => {
      const snapshot = service.getSnapshot()
      return snapshot.busy === false && lastTurn(snapshot).status === 'completed'
    }, 6_000, 'turn after approval')
    const snapshot = service.getSnapshot()
    const command = lastTurn(snapshot).items.find(item => item.type === 'commandExecution')
    expect(command).toMatchObject({ status: 'completed', exitCode: 0 })
    expect(String(command?.aggregatedOutput)).toContain('approved')
    expect(allText(snapshot)).toContain('Approved and done')
  })

  it('declines a command when the user chooses decline', async () => {
    const service = createService()
    await service.ensureReady()
    await service.send('APPROVE this command')
    await waitFor(() => service.getSnapshot().approvals.length === 1, 6_000, 'approval request')
    await service.answerApproval(service.getSnapshot().approvals[0]!.id, 'decline')
    await waitFor(() => {
      const snapshot = service.getSnapshot()
      return snapshot.busy === false && lastTurn(snapshot).status === 'completed'
    }, 6_000, 'declined turn')
    const snapshot = service.getSnapshot()
    expect(lastTurn(snapshot).items.find(item => item.type === 'commandExecution')).toMatchObject({ status: 'declined' })
    expect(allText(snapshot)).toContain('Not approved')
    expect(snapshot.approvals).toEqual([])
  })

  it('rejects unknown or stale approval ids', async () => {
    const service = createService()
    await service.ensureReady()
    await expect(service.answerApproval('does-not-exist', 'accept')).rejects.toThrow(/已处理或已过期/)
  })
})

describe('CodexChatService thread management', () => {
  it('supports newThread followed by selecting an earlier thread', async () => {
    const service = createService()
    await service.ensureReady()
    await service.send('PING')
    await waitFor(() => {
      const snapshot = service.getSnapshot()
      return snapshot.busy === false && snapshot.turns.length === 1 && lastTurn(snapshot).status === 'completed'
    }, 6_000, 'first turn')
    const threadId = service.getSnapshot().activeThreadId!
    await service.newThread()
    expect(service.getSnapshot().activeThreadId).toBeNull()
    expect(service.getSnapshot().turns).toEqual([])
    expect(service.getSnapshot().thread).toBeNull()
    await service.selectThread(threadId)
    const snapshot = service.getSnapshot()
    expect(snapshot.activeThreadId).toBe(threadId)
    expect(snapshot.turns).toHaveLength(1)
    expect(lastTurn(snapshot).items.some(item => item.type === 'agentMessage' && item.text === 'PONG')).toBe(true)
  })

  it('interrupts a running turn', async () => {
    const service = createService()
    await service.ensureReady()
    await service.send('SLOW task')
    await waitFor(() => {
      const snapshot = service.getSnapshot()
      return snapshot.busy === true && snapshot.turns.length === 1 && snapshot.turns[0]!.id.length > 0
    }, 4_000, 'slow turn')
    expect(service.getSnapshot().approvals).toEqual([])
    await service.interrupt()
    await waitFor(() => service.getSnapshot().busy === false, 4_000, 'interrupted turn')
    expect(lastTurn(service.getSnapshot()).status).toBe('interrupted')
  })

  it('persists settings and the active thread across service restarts', async () => {
    const dir = tempDir('ad-persist-')
    const stateFile = join(dir, 'state.json')
    const workspace = tempDir('ad-persist-ws-')
    const savedStore = process.env.FAKE_CODEX_STATE_FILE
    process.env.FAKE_CODEX_STATE_FILE = join(dir, 'fake-store.json')
    try {
      const first = createService({ stateFile, workspace })
      await first.ensureReady()
      await first.send('PING')
      await waitFor(() => {
        const snapshot = first.getSnapshot()
        return snapshot.busy === false && snapshot.turns.length === 1 && lastTurn(snapshot).status === 'completed'
      }, 6_000, 'persist turn')
      const threadId = first.getSnapshot().activeThreadId!
      await first.dispose()
      services.splice(services.indexOf(first), 1)

      const second = createService({ stateFile, workspace })
      await second.ensureReady()
      const snapshot = second.getSnapshot()
      expect(snapshot.activeThreadId).toBe(threadId)
      expect(snapshot.turns).toHaveLength(1)
      expect(allText(snapshot)).toContain('PONG')
      expect(snapshot.threads.map(thread => thread.id)).toContain(threadId)
      await second.send('second PING')
      await waitFor(() => {
        const value = second.getSnapshot()
        return value.busy === false && value.turns.length === 2 && lastTurn(value).status === 'completed'
      }, 6_000, 'second turn after restart')
      expect(second.getSnapshot().activeThreadId).toBe(threadId)
    } finally {
      if (savedStore === undefined) delete process.env.FAKE_CODEX_STATE_FILE
      else process.env.FAKE_CODEX_STATE_FILE = savedStore
    }
  })
})

describe('CodexChatService settings', () => {
  it('validates and applies model, effort, approval policy and sandbox choices', async () => {
    const service = createService()
    await service.ensureReady()
    const updated = await service.saveSettings({ model: 'm-b', effort: 'high', approvalPolicy: 'never', sandbox: 'read-only' })
    expect(updated.settings).toMatchObject({ model: 'm-b', effort: 'high', approvalPolicy: 'never', sandbox: 'read-only' })
    await expect(service.saveSettings({ model: 'nope' })).rejects.toThrow(/未知/)
    await expect(service.saveSettings({ effort: 'ultra' })).rejects.toThrow(/不支持/)
    await expect(service.saveSettings({ approvalPolicy: 'weird' as never })).rejects.toThrow(/无效/)
    await expect(service.saveSettings({ sandbox: 'weird' as never })).rejects.toThrow(/无效/)
    await expect(service.saveSettings({ workspace: join(tempDir(), 'missing') })).rejects.toThrow(/不存在/)
    // Switching to a valid new workspace clears the current thread view.
    await service.send('PING')
    await waitFor(() => service.getSnapshot().busy === false && service.getSnapshot().turns.length === 1, 6_000, 'turn')
    const next = tempDir('ad-ws-next-')
    const switched = await service.saveSettings({ workspace: next })
    expect(switched.settings.workspace).toBe(next)
    expect(switched.activeThreadId).toBeNull()
    expect(switched.turns).toEqual([])
    expect(switched.threads).toEqual([])
  })

  it('builds native sandbox policies for the three UI modes', async () => {
    const { sandboxPolicyFor } = await import('../src/index.js')
    expect(sandboxPolicyFor('danger-full-access', 'C:\\w')).toEqual({ type: 'dangerFullAccess' })
    expect(sandboxPolicyFor('read-only', 'C:\\w')).toEqual({ type: 'readOnly', networkAccess: false })
    expect(sandboxPolicyFor('workspace-write', 'C:\\w')).toEqual({
      type: 'workspaceWrite', writableRoots: ['C:\\w'], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false,
    })
  })
})
