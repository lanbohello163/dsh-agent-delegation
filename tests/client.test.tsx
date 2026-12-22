// @vitest-environment jsdom
import * as React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentsPage, CodexChatPage, MuseChatPage } from '../src/client/index.js'

class FakeEventSource {
  static instances: FakeEventSource[] = []
  onmessage: ((event: { data: string }) => void) | null = null
  onerror: (() => void) | null = null
  closed = false
  constructor(public url: string) { FakeEventSource.instances.push(this) }
  close(): void { this.closed = true }
  emit(snapshot: unknown): void {
    this.onmessage?.({ data: JSON.stringify(snapshot) })
  }
}

const calls: Array<{ url: string; body: Record<string, unknown> }> = []
let stateSnapshot: Record<string, unknown>

function baseSnapshot(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    revision: 1,
    phase: 'ready',
    ready: true,
    busy: false,
    error: null,
    settings: {
      workspace: 'C:\\work\\project',
      model: 'm-a',
      effort: 'low',
      approvalPolicy: 'on-request',
      sandbox: 'workspace-write',
    },
    models: [
      {
        id: 'm-a', displayName: 'Model A', description: 'Primary', isDefault: true, defaultEffort: 'low',
        efforts: [{ value: 'low', label: 'low', description: '' }, { value: 'high', label: 'high', description: '' }],
      },
      {
        id: 'm-b', displayName: 'Model B', description: 'Secondary', isDefault: false, defaultEffort: 'high',
        efforts: [{ value: 'low', label: 'low', description: '' }, { value: 'high', label: 'high', description: '' }],
      },
    ],
    account: { type: 'chatgpt', email: 'tester@example.com', planType: 'plus' },
    rateLimits: {
      limitId: 'codex', planType: 'plus',
      primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: Math.floor(Date.now() / 1000) + 3600 },
      secondary: { usedPercent: 28, windowDurationMins: 10080, resetsAt: Math.floor(Date.now() / 1000) + 86400 * 3 },
      credits: { hasCredits: false, unlimited: false, balance: '0' },
    },
    rateLimitError: null,
    threads: [
      { id: 'thread-1', name: 'Test thread', preview: 'PING', model: 'm-a', updatedAt: Date.now() - 60_000, status: 'idle' },
    ],
    activeThreadId: 'thread-1',
    thread: { id: 'thread-1', name: 'Test thread', preview: 'PING', model: 'm-a', effort: 'low', cwd: 'C:\\work\\project' },
    turns: [
      {
        id: 'turn-1', status: 'completed', error: null,
        items: [
          { id: 'u1', type: 'userMessage', content: [{ type: 'text', text: 'PING' }] },
          { id: 'r1', type: 'reasoning', summary: ['Let me think.'], content: [] },
          { id: 'c1', type: 'commandExecution', command: 'echo hi', cwd: 'C:\\work\\project', status: 'completed', exitCode: 0, aggregatedOutput: 'hi' },
          { id: 'f1', type: 'agentMessage', phase: 'final_answer', text: 'PONG' },
        ],
      },
    ],
    approvals: [],
    plan: null,
    tokenUsage: { totalTokens: 100, inputTokens: 80, cachedInputTokens: 0, outputTokens: 20, contextWindow: 1000 },
    warnings: [],
    updatedAt: Date.now(),
    ...overrides,
  }
}

function response(snapshot: Record<string, unknown>): Response {
  return {
    ok: true,
    status: 200,
    json: async () => ({ ok: true, snapshot }),
  } as unknown as Response
}

beforeEach(() => {
  calls.length = 0
  FakeEventSource.instances = []
  try { localStorage.clear() } catch { /* opaque origin */ }
  stateSnapshot = baseSnapshot()
  ;(globalThis as { EventSource?: unknown }).EventSource = FakeEventSource
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    let body: Record<string, unknown> = {}
    if (typeof init?.body === 'string') body = JSON.parse(init.body) as Record<string, unknown>
    calls.push({ url, body })
    if (url.endsWith('/state')) return response(stateSnapshot)
    if (url.endsWith('/action')) {
      const action = body.action
      if (action === 'approval') {
        stateSnapshot = { ...stateSnapshot, approvals: [], busy: true }
      } else if (action === 'interrupt') {
        stateSnapshot = { ...stateSnapshot, busy: false }
      } else if (action === 'newThread') {
        stateSnapshot = { ...stateSnapshot, activeThreadId: null, thread: null, turns: [] }
      } else if (action === 'saveSettings') {
        const settings = body.settings as Record<string, unknown>
        stateSnapshot = { ...stateSnapshot, settings: { ...(stateSnapshot.settings as Record<string, unknown>), ...settings } }
      } else if (action === 'send') {
        stateSnapshot = { ...stateSnapshot, busy: true }
      }
      return response(stateSnapshot)
    }
    return { ok: false, status: 404, json: async () => ({}) } as unknown as Response
  })
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('Codex chat page', () => {
  it('renders account quota, model selector, threads, transcript items and usage', async () => {
    render(React.createElement(CodexChatPage))
    expect(await screen.findByText('PONG')).toBeTruthy()
    expect(screen.getAllByText('Test thread').length).toBeGreaterThan(0)
    expect(screen.getByText('tester@example.com', { exact: false })).toBeTruthy()
    expect(screen.getByText('5 小时')).toBeTruthy()
    expect(screen.getByText('每周')).toBeTruthy()
    expect(screen.getByText('12%')).toBeTruthy()
    expect(screen.getByText('28%')).toBeTruthy()
    expect(screen.getByText('Let me think.')).toBeTruthy()
    expect(screen.getByText('echo hi')).toBeTruthy()
    expect(screen.getByText('hi')).toBeTruthy()
    expect(screen.getByText(/上下文 100 \/ 1,000/)).toBeTruthy()
    const modelSelect = screen.getByLabelText('Codex 模型') as HTMLSelectElement
    expect(modelSelect.value).toBe('m-a')
    expect([...modelSelect.options].map(option => option.textContent)).toEqual(['Model A', 'Model B'])
    const effortSelect = screen.getByLabelText('推理强度') as HTMLSelectElement
    expect(effortSelect.value).toBe('low')
  })

  it('shows a pending approval and sends the chosen decision', async () => {
    stateSnapshot = baseSnapshot({
      busy: true,
      approvals: [{
        id: '1000', method: 'item/commandExecution/requestApproval', kind: 'command',
        threadId: 'thread-1', turnId: 'turn-2', itemId: 'c2',
        title: 'Codex 请求执行命令', command: 'rm -rf C:\\outside', cwd: 'C:\\work\\project',
        reason: '目标文件位于沙箱可写目录之外', createdAt: Date.now(),
        choices: [
          { id: 'accept', label: '允许一次', decision: 'accept' },
          { id: 'decline', label: '拒绝', decision: 'decline' },
        ],
      }],
    })
    render(React.createElement(CodexChatPage))
    expect(await screen.findByText('Codex 请求执行命令')).toBeTruthy()
    expect(screen.getByText('rm -rf C:\\outside')).toBeTruthy()
    expect(screen.getByText('目标文件位于沙箱可写目录之外')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '允许一次' }))
    await waitFor(() => {
      expect(calls.some(call => call.url.endsWith('/action') && call.body.action === 'approval')).toBe(true)
    })
    const approvalCall = calls.find(call => call.body.action === 'approval')!
    expect(approvalCall.body).toMatchObject({ action: 'approval', id: '1000', choiceId: 'accept' })
  })

  it('sends a prompt, stops a running turn, and starts a new thread', async () => {
    stateSnapshot = baseSnapshot({ busy: false })
    render(React.createElement(CodexChatPage))
    const textarea = await screen.findByPlaceholderText(/Message Codex|给 Codex 发消息/)
    fireEvent.change(textarea, { target: { value: '  hello codex  ' } })
    fireEvent.click(screen.getByRole('button', { name: '发送' }))
    await waitFor(() => expect(calls.some(call => call.body.action === 'send')).toBe(true))
    expect(calls.find(call => call.body.action === 'send')!.body).toMatchObject({ action: 'send', text: 'hello codex' })

    // The host responds with busy=true; show the stop control and click it.
    const source = FakeEventSource.instances[0]!
    source.emit(baseSnapshot({ busy: true }))
    const stop = await screen.findByRole('button', { name: '停止' })
    fireEvent.click(stop)
    await waitFor(() => expect(calls.some(call => call.body.action === 'interrupt')).toBe(true))

    source.emit(baseSnapshot({ busy: false }))
    fireEvent.click(await screen.findByRole('button', { name: /新对话/ }))
    const dialog = await screen.findByRole('dialog', { name: '新建会话' })
    expect((within(dialog).getByLabelText('工作区目录') as HTMLInputElement).value).toBe('C:\\work\\project')
    fireEvent.click(within(dialog).getByRole('button', { name: '开始会话' }))
    await waitFor(() => expect(calls.some(call => call.body.action === 'newThread')).toBe(true))
  })

  it('opens the settings menu and saves model, effort, approval policy and sandbox', async () => {
    render(React.createElement(CodexChatPage))
    await screen.findByText('PONG')
    fireEvent.click(screen.getByRole('button', { name: /设置/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Codex 设置' })
    expect(within(dialog).queryByLabelText('工作区目录')).toBeNull()
    fireEvent.change(within(dialog).getByLabelText('模型'), { target: { value: 'm-b' } })
    // The current effort stays when the new model also supports it.
    expect((within(dialog).getByLabelText('推理强度') as HTMLSelectElement).value).toBe('low')
    fireEvent.change(within(dialog).getByLabelText('推理强度'), { target: { value: 'high' } })
    fireEvent.change(within(dialog).getByLabelText('审批策略'), { target: { value: 'never' } })
    fireEvent.change(within(dialog).getByLabelText('沙箱'), { target: { value: 'read-only' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '保存并应用' }))
    await waitFor(() => expect(calls.some(call => call.body.action === 'saveSettings')).toBe(true))
    const saveCall = calls.find(call => call.body.action === 'saveSettings')!
    expect(saveCall.body.settings).toMatchObject({
      model: 'm-b', effort: 'high', approvalPolicy: 'never', sandbox: 'read-only',
    })
    expect(saveCall.body.settings).not.toHaveProperty('workspace')
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Codex 设置' })).toBeNull())
  })

  it('sets the workspace in the new-session dialog before creating the thread', async () => {
    render(React.createElement(CodexChatPage))
    await screen.findByText('PONG')
    fireEvent.click(screen.getByRole('button', { name: /新对话/ }))
    const dialog = await screen.findByRole('dialog', { name: '新建会话' })
    const workspace = within(dialog).getByLabelText('工作区目录') as HTMLInputElement
    expect(workspace.value).toBe('C:\\work\\project')
    fireEvent.change(workspace, { target: { value: 'C:\\work\\next' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '开始会话' }))
    await waitFor(() => expect(calls.some(call => call.body.action === 'newThread')).toBe(true))
    const saveIndex = calls.findIndex(call => call.body.action === 'saveSettings')
    const newIndex = calls.findIndex(call => call.body.action === 'newThread')
    expect(saveIndex).toBeGreaterThanOrEqual(0)
    expect(newIndex).toBeGreaterThan(saveIndex)
    expect(calls[saveIndex]!.body.settings).toMatchObject({ workspace: 'C:\\work\\next' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '新建会话' })).toBeNull())
  })

  it('shows a streaming placeholder while a turn is running, and errors from failed actions', async () => {
    stateSnapshot = baseSnapshot({
      busy: true,
      turns: [{
        id: 'turn-live', status: 'inProgress', error: null,
        items: [
          { id: 'u2', type: 'userMessage', content: [{ type: 'text', text: 'stream please' }] },
          { id: 'a2', type: 'agentMessage', phase: 'final_answer', text: 'Hel' },
        ],
      }],
    })
    render(React.createElement(CodexChatPage))
    expect(await screen.findByText('Hel')).toBeTruthy()
    expect(screen.getByText('Codex 正在运行')).toBeTruthy()
    expect(screen.getByRole('button', { name: '停止' })).toBeTruthy()

    // A later snapshot grows the same message (streaming).
    FakeEventSource.instances[0]!.emit(baseSnapshot({
      busy: true,
      turns: [{
        id: 'turn-live', status: 'inProgress', error: null,
        items: [
          { id: 'u2', type: 'userMessage', content: [{ type: 'text', text: 'stream please' }] },
          { id: 'a2', type: 'agentMessage', phase: 'final_answer', text: 'Hello world' },
        ],
      }],
    }))
    expect(await screen.findByText('Hello world')).toBeTruthy()
  })

  it('shows account/quota errors and a phase error with retry', async () => {
    stateSnapshot = baseSnapshot({
      phase: 'error', ready: false, error: 'Codex app-server 已退出', busy: false,
      account: null, rateLimits: null, rateLimitError: 'rateLimits unavailable',
      models: [], threads: [], turns: [], activeThreadId: null, thread: null,
    })
    render(React.createElement(CodexChatPage))
    expect((await screen.findAllByText(/Codex app-server 已退出/)).length).toBeGreaterThan(0)
    expect(screen.getByText(/订阅额度不可用/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await waitFor(() => expect(calls.some(call => call.body.action === 'refresh')).toBe(true))
  })

  it('shows a clear connection error when the state route rejects the request', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 401, json: async () => ({}) })))
    render(React.createElement(CodexChatPage))
    expect(await screen.findByText('无法连接到 Codex 页面服务')).toBeTruthy()
    expect(screen.getByText(/HTTP 401/)).toBeTruthy()
    expect(screen.getByRole('button', { name: '重新加载' })).toBeTruthy()
  })

  it('renders the Muse page with Muse labels, approval modes and no Codex sandbox option', async () => {
    const base = baseSnapshot()
    stateSnapshot = baseSnapshot({
      settings: { ...(base.settings as Record<string, unknown>), approvalPolicy: 'onRequest', sandbox: 'trusted' },
      account: { type: 'muse', email: null, planType: 'Pro' },
      rateLimits: {
        planType: 'Pro',
        primary: { usedPercent: 10, windowDurationMins: 300, resetsAt: Math.floor(Date.now() / 1000) + 3600 },
        secondary: { usedPercent: 20, windowDurationMins: 10080, resetsAt: Math.floor(Date.now() / 1000) + 86400 * 3 },
      },
    })
    render(React.createElement(MuseChatPage))
    expect(await screen.findByText('PONG')).toBeTruthy()
    expect(screen.getByText('Muse', { selector: '.ad-brand' })).toBeTruthy()
    expect(screen.getByLabelText('Muse 模型')).toBeTruthy()
    expect(screen.getByText('Pro')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /设置/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Muse 设置' })
    expect(within(dialog).getByLabelText('审批模式')).toBeTruthy()
    expect(within(dialog).queryByLabelText('沙箱')).toBeNull()
    expect(within(dialog).queryByLabelText('工作区目录')).toBeNull()
    const approvalSelect = within(dialog).getByLabelText('审批模式') as HTMLSelectElement
    expect([...approvalSelect.options].map(option => option.value)).toEqual(['onRequest', 'promptUnmatched', 'allowAll', 'denyUnmatched'])
  })

  it('uses one Agents entry: switch providers and create a new session with either provider', async () => {
    render(React.createElement(AgentsPage))
    expect(await screen.findByText('PONG')).toBeTruthy()
    expect(screen.getByText('Agent 会话', { selector: '.ad-brand' })).toBeTruthy()
    const providerSelect = screen.getByLabelText('切换 Agent') as HTMLSelectElement
    expect(providerSelect.value).toBe('codex')
    expect([...providerSelect.options].map(option => option.textContent)).toEqual(['Codex', 'Muse'])
    fireEvent.change(providerSelect, { target: { value: 'muse' } })
    await waitFor(() => expect(calls.some(call => call.url.includes('/muse/state'))).toBe(true))
    expect(await screen.findByLabelText('Muse 模型')).toBeTruthy()
    expect((screen.getByLabelText('切换 Agent') as HTMLSelectElement).value).toBe('muse')

    fireEvent.click(screen.getByRole('button', { name: /新对话/ }))
    const menu = await screen.findByRole('menu', { name: '新建会话' })
    expect(within(menu).getByRole('menuitem', { name: /与 Codex 新对话/ })).toBeTruthy()
    expect(within(menu).getByRole('menuitem', { name: /与 Muse 新对话/ })).toBeTruthy()
    fireEvent.click(within(menu).getByRole('menuitem', { name: /与 Codex 新对话/ }))
    const newDialog = await screen.findByRole('dialog', { name: '新建会话' })
    expect((within(newDialog).getByLabelText('Agent') as HTMLSelectElement).value).toBe('codex')
    expect((within(newDialog).getByLabelText('工作区目录') as HTMLInputElement).value).toBe('')
    fireEvent.click(within(newDialog).getByRole('button', { name: '开始会话' }))
    await waitFor(() => expect(calls.some(call => (call.url === 'http://localhost:3000/plugins/dsh-agent-delegation/action' || call.url.endsWith('/plugins/dsh-agent-delegation/action')) && call.body.action === 'newThread')).toBe(true))
    expect(await screen.findByLabelText('Codex 模型')).toBeTruthy()
    expect((screen.getByLabelText('切换 Agent') as HTMLSelectElement).value).toBe('codex')
  })
})
