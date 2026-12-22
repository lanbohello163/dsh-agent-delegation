// Minimal fake of `codex app-server` used by the plugin's service tests.
// Implements the JSON-RPC subset dsh-agent-delegation speaks.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'

let nextThread = 1
let nextTurn = 1
let nextItem = 1
let nextApproval = 1000
const storeFile = process.env.FAKE_CODEX_STATE_FILE
const threads = new Map()
const pendingServerRequests = new Map()
const activeTurns = new Map()
let rateLimitUsed = 3
let turnCounter = 1

if (storeFile !== undefined && existsSync(storeFile)) {
  try {
    const saved = JSON.parse(readFileSync(storeFile, 'utf8'))
    for (const thread of saved.threads ?? []) threads.set(thread.id, thread)
    if (typeof saved.rateLimitUsed === 'number') rateLimitUsed = saved.rateLimitUsed
    if (typeof saved.turnCounter === 'number') turnCounter = saved.turnCounter
  } catch { /* corrupt test state */ }
}

function persist() {
  if (storeFile === undefined) return
  try {
    writeFileSync(storeFile, JSON.stringify({ threads: [...threads.values()], rateLimitUsed, turnCounter }), 'utf8')
  } catch { /* best effort */ }
}

const MODELS = [
  {
    id: 'm-a', model: 'm-a', displayName: 'Model A', description: 'Primary model', isDefault: true,
    supportedReasoningEfforts: [
      { reasoningEffort: 'low', description: 'low' },
      { reasoningEffort: 'medium', description: 'medium' },
      { reasoningEffort: 'high', description: 'high' },
    ],
    defaultReasoningEffort: 'low',
  },
  {
    id: 'm-b', model: 'm-b', displayName: 'Model B', description: 'Secondary model', isDefault: false,
    supportedReasoningEfforts: [
      { reasoningEffort: 'low', description: 'low' },
      { reasoningEffort: 'high', description: 'high' },
    ],
    defaultReasoningEffort: 'high',
  },
]

function send(payload) {
  process.stdout.write(`${JSON.stringify(payload)}\n`)
}

function notify(method, params) {
  send({ jsonrpc: '2.0', method, params: params ?? {} })
}

function serverRequest(id, method, params) {
  return new Promise((resolve) => {
    pendingServerRequests.set(id, resolve)
    send({ jsonrpc: '2.0', id, method, params })
  })
}

function threadView(thread) {
  return {
    id: thread.id,
    sessionId: thread.id,
    preview: thread.preview ?? '',
    ephemeral: false,
    model: thread.model ?? 'm-a',
    reasoningEffort: thread.reasoningEffort ?? 'low',
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt,
    status: thread.status ?? { type: 'idle' },
    cwd: thread.cwd,
    turns: thread.turns ?? [],
    name: thread.name ?? null,
  }
}

function makeTurn(thread, turnId) {
  return { id: turnId, status: 'inProgress', items: [], error: null, startedAt: Date.now(), completedAt: null, durationMs: null }
}

function item(turn, type, fields) {
  const entry = { id: `${turn.id}-item-${nextItem++}`, type, ...fields }
  turn.items.push(entry)
  return entry
}

function finishTurn(thread, turn, status, error = null) {
  turn.status = status
  turn.error = error
  turn.completedAt = Date.now()
  thread.status = { type: 'idle' }
  thread.updatedAt = Date.now()
  const finalTurn = { ...turn, items: turn.items.filter(entry => entry.type === 'agentMessage' && entry.phase !== 'commentary').slice(-1) }
  const stored = thread.turns.find(entry => entry.id === turn.id)
  if (stored !== undefined) Object.assign(stored, finalTurn)
  else thread.turns.push(finalTurn)
  notify('turn/completed', { threadId: thread.id, turn: stored ?? finalTurn })
  activeTurns.delete(turn.id)
  persist()
}

async function runTurn(thread, turn, prompt) {
  notify('thread/status/changed', { threadId: thread.id, status: { type: 'active', activeFlags: [] } })
  notify('turn/started', { threadId: thread.id, turn: { id: turn.id, status: 'inProgress', items: [], error: null, startedAt: Date.now() } })
  await sleep(20)

  const userText = item(turn, 'userMessage', { content: [{ type: 'text', text: prompt }], clientId: null })
  notify('item/started', { threadId: thread.id, turnId: turn.id, item: { ...userText } })
  notify('item/completed', { threadId: thread.id, turnId: turn.id, item: { ...userText } })

  if (prompt.includes('SLOW')) {
    if (!activeTurns.has(turn.id)) return
    notify('item/started', { threadId: thread.id, turnId: turn.id, item: { id: item(turn, 'agentMessage', { text: '', phase: 'final_answer' }).id, type: 'agentMessage', text: '', phase: 'final_answer' } })
    return
  }

  if (prompt.includes('REASON')) {
    const reasoning = item(turn, 'reasoning', { summary: [], content: [] })
    notify('item/started', { threadId: thread.id, turnId: turn.id, item: { ...reasoning } })
    notify('item/reasoning/summaryTextDelta', { threadId: thread.id, turnId: turn.id, itemId: reasoning.id, delta: 'Let me think. ', summaryIndex: 0 })
    notify('item/reasoning/summaryTextDelta', { threadId: thread.id, turnId: turn.id, itemId: reasoning.id, delta: 'Then answer.', summaryIndex: 0 })
    reasoning.summary = ['Let me think. Then answer.']
    notify('item/completed', { threadId: thread.id, turnId: turn.id, item: { ...reasoning } })
  }

  if (prompt.includes('APPROVE')) {
    const command = item(turn, 'commandExecution', {
      command: 'Set-Content -Path C:\\outside\\x.txt -Value hi', cwd: thread.cwd, status: 'inProgress',
      aggregatedOutput: '', exitCode: null,
    })
    notify('item/started', { threadId: thread.id, turnId: turn.id, item: { ...command } })
    const approvalId = nextApproval++
    const decision = await serverRequest(approvalId, 'item/commandExecution/requestApproval', {
      kind: 'command', threadId: thread.id, turnId: turn.id, itemId: command.id,
      startedAtMs: Date.now(), environmentId: 'local',
      reason: '目标文件位于沙箱可写目录之外',
      command: command.command, cwd: thread.cwd,
      availableDecisions: ['accept', 'acceptForSession', 'decline', 'cancel'],
    })
    notify('serverRequest/resolved', { threadId: thread.id, requestId: approvalId })
    const accepted = decision?.decision === 'accept' || decision?.decision === 'acceptForSession'
    const completed = {
      ...command,
      status: accepted ? 'completed' : 'declined',
      aggregatedOutput: accepted ? 'approved\n' : 'declined by user\n',
      exitCode: accepted ? 0 : null,
    }
    notify('item/completed', { threadId: thread.id, turnId: turn.id, item: completed })
    const message = item(turn, 'agentMessage', { text: accepted ? 'Approved and done' : 'Not approved', phase: 'final_answer' })
    notify('item/started', { threadId: thread.id, turnId: turn.id, item: { ...message, text: '' } })
    notify('item/agentMessage/delta', { threadId: thread.id, turnId: turn.id, itemId: message.id, delta: message.text })
    notify('item/completed', { threadId: thread.id, turnId: turn.id, item: { ...message } })
  } else {
    const message = prompt.includes('PING') ? 'PONG' : `ECHO:${prompt}`
    const agentMessage = item(turn, 'agentMessage', { text: '', phase: 'commentary' })
    notify('item/started', { threadId: thread.id, turnId: turn.id, item: { ...agentMessage } })
    notify('item/agentMessage/delta', { threadId: thread.id, turnId: turn.id, itemId: agentMessage.id, delta: 'Working on it' })
    agentMessage.text = 'Working on it'
    notify('item/completed', { threadId: thread.id, turnId: turn.id, item: { ...agentMessage } })
    const final = item(turn, 'agentMessage', { text: '', phase: 'final_answer' })
    notify('item/started', { threadId: thread.id, turnId: turn.id, item: { ...final } })
    const midpoint = Math.ceil(message.length / 2)
    notify('item/agentMessage/delta', { threadId: thread.id, turnId: turn.id, itemId: final.id, delta: message.slice(0, midpoint) })
    await sleep(40)
    notify('item/agentMessage/delta', { threadId: thread.id, turnId: turn.id, itemId: final.id, delta: message.slice(midpoint) })
    final.text = message
    notify('item/completed', { threadId: thread.id, turnId: turn.id, item: { ...final } })
  }

  notify('thread/tokenUsage/updated', {
    threadId: thread.id, turnId: turn.id,
    tokenUsage: { total: { totalTokens: 100, inputTokens: 80, cachedInputTokens: 10, outputTokens: 20 }, last: { totalTokens: 100, inputTokens: 80, cachedInputTokens: 10, outputTokens: 20 }, modelContextWindow: 1000 },
  })
  rateLimitUsed += 1
  notify('account/rateLimits/updated', { rateLimits: rateLimitSnapshot() })
  finishTurn(thread, turn, 'completed')
}

function rateLimitSnapshot() {
  return {
    limitId: 'codex', limitName: null, normalModelSlug: null,
    primary: { usedPercent: rateLimitUsed, windowDurationMins: 300, resetsAt: Math.floor(Date.now() / 1000) + 3600 },
    secondary: { usedPercent: 28, windowDurationMins: 10080, resetsAt: Math.floor(Date.now() / 1000) + 86400 * 3 },
    credits: { hasCredits: false, unlimited: false, balance: '0' },
    individualLimit: null, spendControlReached: false, planType: 'plus', rateLimitReachedType: null,
  }
}

function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)) }

async function handleRequest(id, method, params) {
  switch (method) {
    case 'initialize':
      send({ jsonrpc: '2.0', id, result: { userAgent: 'fake-codex/0.0.0', codexHome: '/fake', platformFamily: 'windows', platformOs: 'windows' } })
      return
    case 'account/read':
      send({ jsonrpc: '2.0', id, result: { account: { type: 'chatgpt', email: 'tester@example.com', planType: 'plus', workspaceName: null }, requiresOpenaiAuth: true } })
      return
    case 'account/rateLimits/read':
      send({ jsonrpc: '2.0', id, result: { ordinaryUsageAllowed: true, rateLimits: rateLimitSnapshot(), rateLimitsByLimitId: { codex: rateLimitSnapshot() }, accountId: 'acc' } })
      return
    case 'model/list':
      send({ jsonrpc: '2.0', id, result: { data: MODELS, nextCursor: null } })
      return
    case 'thread/list': {
      const cwd = params?.cwd
      const list = [...threads.values()].filter(thread => cwd === undefined || thread.cwd === cwd).sort((a, b) => b.updatedAt - a.updatedAt)
      send({ jsonrpc: '2.0', id, result: { data: list.map(threadView), nextCursor: null } })
      return
    }
    case 'thread/start': {
      const threadId = params?.ephemeral === true ? `ephemeral-${nextThread}` : `thread-${nextThread}-${process.pid}-${Date.now().toString(36)}`
      nextThread += 1
      const thread = {
        id: threadId, cwd: params?.cwd ?? process.cwd(), model: params?.model ?? 'm-a',
        reasoningEffort: params?.effort ?? 'low', createdAt: Date.now(), updatedAt: Date.now(),
        turns: [], status: { type: 'idle' }, preview: '', name: null,
        approvalPolicy: params?.approvalPolicy ?? 'on-request', sandbox: params?.sandbox ?? 'workspace-write',
      }
      if (params?.ephemeral !== true) threads.set(threadId, thread)
      send({ jsonrpc: '2.0', id, result: { thread: threadView(thread), model: thread.model, cwd: thread.cwd, approvalPolicy: thread.approvalPolicy } })
      notify('thread/started', { thread: threadView(thread) })
      persist()
      return
    }
    case 'thread/resume': {
      const thread = threads.get(params?.threadId)
      if (thread === undefined) {
        send({ jsonrpc: '2.0', id, error: { code: -32600, message: `thread not found: ${params?.threadId}` } })
        return
      }
      send({ jsonrpc: '2.0', id, result: { thread: threadView(thread), model: thread.model, cwd: thread.cwd, approvalPolicy: thread.approvalPolicy } })
      return
    }
    case 'turn/start': {
      const thread = threads.get(params?.threadId)
      if (thread === undefined) {
        send({ jsonrpc: '2.0', id, error: { code: -32600, message: 'thread not found' } })
        return
      }
      const turnId = `turn-${nextTurn++}-${process.pid}-${Date.now().toString(36)}`
      const turn = makeTurn(thread, turnId)
      thread.turns.push(turn)
      thread.updatedAt = Date.now()
      if (params?.model) thread.model = params.model
      const text = Array.isArray(params?.input) ? params.input.map(part => part?.text ?? '').join('') : ''
      if (text.includes('SLOW')) activeTurns.set(turn.id, { thread, turn, cancelled: false })
      send({ jsonrpc: '2.0', id, result: { turn: { ...turn } } })
      void runTurn(thread, turn, text).catch((error) => {
        finishTurn(thread, turn, 'failed', { message: String(error?.message ?? error) })
      })
      return
    }
    case 'turn/interrupt': {
      const active = activeTurns.get(params?.turnId)
      send({ jsonrpc: '2.0', id, result: {} })
      if (active !== undefined) {
        notify('turn/completed', { threadId: active.thread.id, turn: { ...active.turn, status: 'interrupted', error: null } })
        active.turn.status = 'interrupted'
        active.thread.status = { type: 'idle' }
        active.thread.updatedAt = Date.now()
        activeTurns.delete(active.turn.id)
        persist()
      }
      return
    }
    case 'thread/name/set':
    case 'turn/settings/update':
    case 'thread/settings/update':
      send({ jsonrpc: '2.0', id, result: {} })
      return
    default:
      send({ jsonrpc: '2.0', id, error: { code: -32601, message: `fake does not implement ${method}` } })
  }
}

let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let index
  while ((index = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, index).trim()
    buffer = buffer.slice(index + 1)
    if (!line) continue
    let message
    try { message = JSON.parse(line) } catch { continue }
    if (message.id !== undefined && message.method === undefined) {
      const pending = pendingServerRequests.get(message.id)
      if (pending !== undefined) {
        pendingServerRequests.delete(message.id)
        pending(message.result ?? {})
      }
      continue
    }
    if (message.method === undefined) continue
    if (message.id === undefined) continue // notification from client (initialized)
    void handleRequest(message.id, message.method, message.params ?? {})
  }
})
process.stdin.on('end', () => { setTimeout(() => process.exit(0), 10) })
