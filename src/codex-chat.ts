import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import {
  CodexAppServerClient,
  type CodexLoggerLike,
  type CodexNotification,
  type CodexServerRequest,
} from './codex-appserver.js'
import {
  CODEX_APPROVAL_POLICIES,
  CODEX_SANDBOX_MODES,
  type CodexApprovalPolicy,
  type CodexSandboxMode,
} from './config.js'

/**
 * Stateful host service for the Codex chat page. One long-lived official
 * `codex app-server` process drives one active thread at a time; the page
 * receives snapshots over SSE and sends commands through POST actions.
 */

export interface CodexChatSettings {
  workspace: string
  model: string
  effort: string
  approvalPolicy: CodexApprovalPolicy
  sandbox: CodexSandboxMode
}

export interface CodexModelView {
  id: string
  displayName: string
  description: string
  isDefault: boolean
  defaultEffort: string
  efforts: Array<{ value: string; label: string; description: string }>
}

export interface CodexThreadSummary {
  id: string
  name: string
  preview: string
  model: string | null
  updatedAt: number
  status: string
}

export interface CodexTurnView {
  id: string
  status: string
  error: string | null
  items: Array<Record<string, unknown>>
}

export interface CodexApprovalChoice {
  id: string
  label: string
  decision: unknown
}

export interface CodexApprovalView {
  id: string
  method: string
  kind: 'command' | 'fileChange'
  threadId: string
  turnId: string
  itemId: string
  title: string
  command?: string
  cwd?: string
  reason?: string
  grantRoot?: string
  choices: CodexApprovalChoice[]
  createdAt: number
}

export interface CodexTokenUsageView {
  totalTokens: number
  /** Tokens in the most recent turn's context snapshot (used for the context window meter). */
  lastTokens: number
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  contextWindow: number | null
}

export interface CodexChatSnapshot {
  revision: number
  phase: 'idle' | 'starting' | 'ready' | 'error'
  ready: boolean
  busy: boolean
  error: string | null
  settings: CodexChatSettings
  models: CodexModelView[]
  account: { type: string; email: string | null; planType: string | null; workspaceName?: string | null } | null
  rateLimits: Record<string, unknown> | null
  rateLimitError: string | null
  threads: CodexThreadSummary[]
  activeThreadId: string | null
  thread: { id: string; name: string; preview: string; model: string | null; effort: string | null; cwd: string | null } | null
  turns: CodexTurnView[]
  approvals: CodexApprovalView[]
  plan: { explanation: string | null; steps: Array<{ step: string; status: string }> } | null
  tokenUsage: CodexTokenUsageView | null
  warnings: string[]
  updatedAt: number
}

export interface CodexChatServiceOptions {
  codexCommand?: string
  defaultModel?: string
  defaultSandbox?: CodexSandboxMode
  defaultApprovalPolicy?: CodexApprovalPolicy
  defaultWorkspace?: string
  /** Resolve the current DSH workspace when nothing was saved or configured. */
  resolveWorkspace?: () => string | undefined
  stateFile?: string
  logger?: CodexLoggerLike
  /** Coalesce snapshot broadcasts (default 80ms). */
  broadcastMs?: number
}

interface ApprovalRecord extends CodexApprovalView {
  rawId: number | string
}

interface RuntimeState {
  phase: CodexChatSnapshot['phase']
  ready: boolean
  busy: boolean
  error: string | null
  settings: CodexChatSettings
  models: CodexModelView[]
  account: CodexChatSnapshot['account']
  rateLimits: Record<string, unknown> | null
  rateLimitError: string | null
  threads: CodexThreadSummary[]
  activeThreadId: string | null
  thread: CodexChatSnapshot['thread']
  turns: CodexTurnView[]
  plan: CodexChatSnapshot['plan']
  tokenUsage: CodexTokenUsageView | null
  warnings: string[]
}

interface PersistedState {
  version: 1
  settings?: Partial<CodexChatSettings>
  threadId?: string | null
  threadWorkspace?: string | null
}

const DEFAULT_APPROVAL: CodexApprovalPolicy = 'on-request'
const DEFAULT_SANDBOX: CodexSandboxMode = 'workspace-write'
const MAX_WARNINGS = 30

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : undefined
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

function normalizeWorkspace(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (trimmed.length === 0) return undefined
  try {
    return resolve(trimmed)
  } catch {
    return undefined
  }
}

/** Convert the UI sandbox mode into the `SandboxPolicy` object `turn/start` expects. */
export function sandboxPolicyFor(mode: CodexSandboxMode, cwd: string): Record<string, unknown> {
  if (mode === 'danger-full-access') return { type: 'dangerFullAccess' }
  if (mode === 'read-only') return { type: 'readOnly', networkAccess: false }
  return {
    type: 'workspaceWrite',
    writableRoots: [cwd],
    networkAccess: false,
    excludeTmpdirEnvVar: false,
    excludeSlashTmp: false,
  }
}

function decisionLabel(decision: unknown): string {
  if (typeof decision === 'string') {
    switch (decision) {
      case 'accept': return '允许一次'
      case 'acceptForSession': return '本会话始终允许'
      case 'decline': return '拒绝'
      case 'cancel': return '取消本回合'
      default: return decision
    }
  }
  const record = asRecord(decision)
  if (record !== undefined && record.acceptWithExecpolicyAmendment !== undefined) return '始终允许这类命令'
  if (record !== undefined && record.applyNetworkPolicyAmendment !== undefined) return '允许此网络策略'
  return '允许'
}

export function approvalChoices(method: string, params: Record<string, unknown>): CodexApprovalChoice[] {
  const available = Array.isArray(params.availableDecisions)
    ? params.availableDecisions as unknown[]
    : undefined
  const raw: unknown[] = available !== undefined && available.length > 0
    ? available
    : ['accept', 'acceptForSession', 'decline', 'cancel']
  const choices: CodexApprovalChoice[] = []
  const seen = new Set<string>()
  for (const decision of raw) {
    let id: string
    if (typeof decision === 'string') id = decision
    else if (asRecord(decision)?.acceptWithExecpolicyAmendment !== undefined) id = 'acceptWithExecpolicyAmendment'
    else if (asRecord(decision)?.applyNetworkPolicyAmendment !== undefined) id = 'applyNetworkPolicyAmendment'
    else continue
    if (seen.has(id)) continue
    seen.add(id)
    choices.push({ id, label: decisionLabel(decision), decision })
  }
  if (choices.length === 0) {
    for (const decision of ['accept', 'decline'] as const) choices.push({ id: decision, label: decisionLabel(decision), decision })
  }
  // Rejecting must stay available even if a provider lists only permissive decisions.
  if (!choices.some(choice => choice.id === 'decline')) {
    choices.push({ id: 'decline', label: decisionLabel('decline'), decision: 'decline' })
  }
  return choices
}

function approvalView(request: CodexServerRequest): CodexApprovalView | undefined {
  const params = request.params ?? {}
  const isCommand = request.method === 'item/commandExecution/requestApproval'
  const isFile = request.method === 'item/fileChange/requestApproval'
  if (!isCommand && !isFile) return undefined
  const choices = approvalChoices(request.method, params)
  const id = String(request.id)
  return {
    id,
    method: request.method,
    kind: isCommand ? 'command' : 'fileChange',
    threadId: asString(params.threadId) ?? '',
    turnId: asString(params.turnId) ?? '',
    itemId: asString(params.itemId) ?? '',
    title: isCommand ? 'Codex 请求执行命令' : 'Codex 请求修改文件',
    ...(asString(params.command) !== undefined ? { command: asString(params.command)! } : {}),
    ...(asString(params.cwd) !== undefined ? { cwd: asString(params.cwd)! } : {}),
    ...(asString(params.reason) !== undefined ? { reason: asString(params.reason)! } : {}),
    ...(asString(params.grantRoot) !== undefined ? { grantRoot: asString(params.grantRoot)! } : {}),
    choices,
    createdAt: Date.now(),
  }
}

function threadStatusLabel(status: unknown): string {
  if (typeof status === 'string') return status
  const record = asRecord(status)
  if (record === undefined) return 'idle'
  if (record.type === 'active') return 'active'
  if (record.type === 'systemError') return 'systemError'
  if (record.type === 'notLoaded') return 'notLoaded'
  return 'idle'
}

function summarizeThread(thread: Record<string, unknown>): CodexThreadSummary {
  return {
    id: asString(thread.id) ?? '',
    name: asString(thread.name) ?? '',
    preview: asString(thread.preview) ?? '',
    model: asString(thread.model) ?? null,
    updatedAt: asNumber(thread.updatedAt) ?? 0,
    status: threadStatusLabel(thread.status),
  }
}

function normalizeTurn(turn: Record<string, unknown>): CodexTurnView {
  const errorRecord = asRecord(turn.error)
  const errorMessage = asString(errorRecord?.message)
  return {
    id: asString(turn.id) ?? '',
    status: asString(turn.status) ?? 'inProgress',
    error: errorMessage ?? null,
    items: Array.isArray(turn.items) ? turn.items.map(item => asRecord(item) ?? {}) : [],
  }
}

function normalizeThreadView(thread: Record<string, unknown> | null): CodexChatSnapshot['thread'] {
  if (thread === null) return null
  return {
    id: asString(thread.id) ?? '',
    name: asString(thread.name) ?? '',
    preview: asString(thread.preview) ?? '',
    model: asString(thread.model) ?? null,
    effort: asString(thread.reasoningEffort) ?? null,
    cwd: asString(thread.cwd) ?? null,
  }
}

function capText(text: string, max: number): string {
  if (text.length <= max) return text
  const head = Math.floor(max * 0.6)
  const tail = max - head
  return `${text.slice(0, head)}\n…（已截断 ${text.length - max} 字符）…\n${text.slice(-tail)}`
}

function trimItem(item: Record<string, unknown>): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...item }
  const type = item.type
  if (type === 'agentMessage' && typeof item.text === 'string' && item.text.length > 200_000) {
    copy.text = capText(item.text, 200_000)
  }
  if (type === 'reasoning') {
    const summary = Array.isArray(item.summary) ? item.summary.map(entry => typeof entry === 'string' ? capText(entry, 16_000) : entry) : item.summary
    const content = Array.isArray(item.content) ? item.content.map(entry => typeof entry === 'string' ? capText(entry, 16_000) : entry) : item.content
    copy.summary = summary
    copy.content = content
  }
  if (type === 'commandExecution' && typeof item.aggregatedOutput === 'string' && item.aggregatedOutput.length > 32_000) {
    copy.aggregatedOutput = capText(item.aggregatedOutput, 32_000)
  }
  if (type === 'fileChange' && Array.isArray(item.changes)) {
    copy.changes = item.changes.map(change => {
      const record = asRecord(change)
      if (record === undefined) return change
      return typeof record.diff === 'string' && record.diff.length > 24_000
        ? { ...record, diff: capText(record.diff, 24_000) }
        : { ...record }
    })
  }
  return copy
}

function defaultStateFile(): string {
  return join(homedir(), '.dsh', 'agent-delegation-codex.json')
}

export class CodexChatService {
  private readonly options: CodexChatServiceOptions
  private readonly client: CodexAppServerClient
  private readonly stateFile: string
  private readonly broadcastMs: number
  private readonly listeners = new Set<(snapshot: CodexChatSnapshot) => void>()
  private readonly approvals = new Map<string, ApprovalRecord>()
  private readonly suppressedThreads = new Set<string>()
  private state: RuntimeState
  private revision = 0
  private ensurePromise: Promise<void> | undefined
  private refreshAfterTurnTimer: ReturnType<typeof setTimeout> | undefined
  private broadcastTimer: ReturnType<typeof setTimeout> | undefined
  private lastBroadcastAt = 0
  private activeTurnId: string | undefined
  private disposed = false
  private restoreAttempted = false
  private readonly now: () => number

  constructor(options: CodexChatServiceOptions = {}) {
    this.options = options
    this.now = () => Date.now()
    this.stateFile = options.stateFile ?? defaultStateFile()
    this.broadcastMs = options.broadcastMs ?? 80
    this.client = new CodexAppServerClient({
      ...(options.codexCommand !== undefined && options.codexCommand.trim().length > 0
        ? { command: options.codexCommand.trim() }
        : {}),
      ...(options.logger === undefined ? {} : { logger: options.logger }),
      onNotification: (notification) => this.handleNotification(notification),
      onServerRequest: (request) => this.handleServerRequest(request),
      onExit: (reason) => this.handleExit(reason),
    })
    this.state = this.initialState()
    this.loadPersisted()
  }

  // ── public API ────────────────────────────────────────────────────────────

  getSnapshot(): CodexChatSnapshot {
    return {
      revision: this.revision,
      phase: this.state.phase,
      ready: this.state.ready,
      busy: this.state.busy,
      error: this.state.error,
      settings: { ...this.state.settings },
      models: this.state.models,
      account: this.state.account,
      rateLimits: this.state.rateLimits,
      rateLimitError: this.state.rateLimitError,
      threads: this.state.threads,
      activeThreadId: this.state.activeThreadId,
      thread: this.state.thread,
      turns: this.state.turns.map(turn => ({ ...turn, items: turn.items.map(trimItem) })),
      approvals: [...this.approvals.values()].map(({ rawId: _rawId, ...view }) => view),
      plan: this.state.plan,
      tokenUsage: this.state.tokenUsage,
      warnings: this.state.warnings,
      updatedAt: this.now(),
    }
  }

  subscribe(listener: (snapshot: CodexChatSnapshot) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** Start the app-server and load account, models, threads (idempotent). */
  async ensureReady(): Promise<void> {
    if (this.disposed) throw new Error('Codex 服务已关闭')
    if (this.state.ready && this.client.running) return
    if (this.ensurePromise !== undefined) return this.ensurePromise
    this.ensurePromise = this.ensureReadyInternal().finally(() => { this.ensurePromise = undefined })
    return this.ensurePromise
  }

  private async ensureReadyInternal(): Promise<void> {
    this.state.phase = 'starting'
    this.state.error = null
    this.touch(true)
    try {
      await this.client.start()
      await Promise.allSettled([
        this.refreshAccountInternal(),
        this.loadModelsInternal(),
        this.loadThreadsInternal(),
      ])
      this.reconcileSettings()
      if (!this.restoreAttempted) {
        this.restoreAttempted = true
        if (this.state.activeThreadId !== null) {
          try {
            await this.resumeThreadInternal(this.state.activeThreadId)
          } catch (error) {
            this.pushWarning(`无法恢复上次的 Codex 会话：${describe(error)}`)
            this.clearActiveThread()
            this.persist()
          }
        }
      }
      this.state.phase = 'ready'
      this.state.ready = true
      this.state.error = null
      this.touch(true)
    } catch (error) {
      this.state.phase = 'error'
      this.state.ready = false
      this.state.error = describe(error)
      this.touch(true)
      throw error
    }
  }

  async refresh(): Promise<CodexChatSnapshot> {
    await this.ensureReady()
    await Promise.allSettled([
      this.refreshAccountInternal(),
      this.loadModelsInternal(),
      this.loadThreadsInternal(),
    ])
    this.reconcileSettings()
    this.touch(true)
    return this.getSnapshot()
  }

  async saveSettings(patch: Partial<CodexChatSettings>): Promise<CodexChatSnapshot> {
    if (patch.workspace !== undefined) {
      const workspace = normalizeWorkspace(patch.workspace)
      if (workspace === undefined || !isDirectory(workspace)) {
        throw new Error('工作目录不存在或不是文件夹')
      }
      if (workspace !== this.state.settings.workspace) {
        if (this.state.busy) throw new Error('当前回合正在运行，请等待结束或先停止后再切换工作区')
        this.state.settings.workspace = workspace
        this.clearActiveThread()
        this.syncApprovals()
        if (this.state.ready) await this.loadThreadsInternal().catch(() => undefined)
      }
    }
    if (patch.model !== undefined) {
      if (this.state.models.length > 0 && !this.state.models.some(model => model.id === patch.model)) {
        throw new Error(`未知的 Codex 模型：${patch.model}`)
      }
      if (this.state.settings.model !== patch.model) {
        this.state.settings.model = patch.model
        this.ensureEffortValid()
      }
    }
    if (patch.effort !== undefined) {
      const allowed = this.currentModel()?.efforts.map(entry => entry.value) ?? []
      if (allowed.length > 0 && !allowed.includes(patch.effort)) {
        throw new Error(`模型 ${this.state.settings.model} 不支持推理强度 ${patch.effort}`)
      }
      this.state.settings.effort = patch.effort
    }
    if (patch.approvalPolicy !== undefined) {
      if (!CODEX_APPROVAL_POLICIES.includes(patch.approvalPolicy)) throw new Error('无效的审批策略')
      this.state.settings.approvalPolicy = patch.approvalPolicy
    }
    if (patch.sandbox !== undefined) {
      if (!CODEX_SANDBOX_MODES.includes(patch.sandbox)) throw new Error('无效的沙箱模式')
      this.state.settings.sandbox = patch.sandbox
    }
    this.persist()
    this.touch(true)
    return this.getSnapshot()
  }

  /** Clear the active thread so the next prompt starts a fresh Codex thread. */
  async newThread(): Promise<CodexChatSnapshot> {
    if (this.state.busy) throw new Error('当前回合正在运行，请等待结束或先停止')
    await this.ensureReady().catch(() => undefined)
    this.clearActiveThread()
    this.syncApprovals()
    this.persist()
    this.touch(true)
    return this.getSnapshot()
  }

  async selectThread(threadId: string): Promise<CodexChatSnapshot> {
    if (this.state.busy) throw new Error('当前回合正在运行，请等待结束或先停止')
    await this.ensureReady()
    const id = threadId.trim()
    if (id.length === 0) throw new Error('缺少 threadId')
    await this.resumeThreadInternal(id)
    this.persist()
    this.touch(true)
    return this.getSnapshot()
  }

  async send(text: string): Promise<{ threadId: string; turnId: string }> {
    const prompt = text.trim()
    if (prompt.length === 0) throw new Error('请输入要发送给 Codex 的内容')
    await this.ensureReady()
    if (this.state.busy) throw new Error('Codex 正在回复，请等待结束或点击停止')
    const settings = this.state.settings
    if (!this.state.thread || this.state.activeThreadId === null) {
      const started = asRecord(await this.client.request('thread/start', {
        cwd: settings.workspace,
        ...(settings.model.length > 0 ? { model: settings.model } : {}),
        approvalPolicy: settings.approvalPolicy,
        sandbox: settings.sandbox,
      }))
      const thread = asRecord(started?.thread)
      if (thread === undefined) throw new Error('Codex thread/start 未返回线程')
      this.applyThread(thread)
    }
    const threadId = this.state.activeThreadId
    if (threadId === null) throw new Error('没有可用的 Codex 线程')
    this.state.error = null
    this.state.plan = null
    this.state.busy = true
    this.touch(true)
    try {
      const result = asRecord(await this.client.request('turn/start', {
        threadId,
        input: [{ type: 'text', text: prompt, text_elements: [] }],
        ...(settings.model.length > 0 ? { model: settings.model } : {}),
        ...(settings.effort.length > 0 ? { effort: settings.effort } : {}),
        approvalPolicy: settings.approvalPolicy,
        sandboxPolicy: sandboxPolicyFor(settings.sandbox, settings.workspace),
      }))
      const turn = asRecord(result?.turn)
      if (turn !== undefined) {
        const normalized = normalizeTurn(turn)
        this.activeTurnId = normalized.id
        this.upsertTurn(normalized)
      }
      this.touch(true)
      return { threadId, turnId: this.activeTurnId ?? '' }
    } catch (error) {
      this.state.busy = false
      this.state.error = describe(error)
      this.touch(true)
      throw error
    }
  }

  async interrupt(): Promise<CodexChatSnapshot> {
    const threadId = this.state.activeThreadId
    const turnId = this.activeTurnId
    if (threadId === null || turnId === undefined) throw new Error('当前没有正在运行的 Codex 回合')
    await this.client.request('turn/interrupt', { threadId, turnId })
    this.touch(true)
    return this.getSnapshot()
  }

  async answerApproval(id: string, choiceId: string): Promise<CodexChatSnapshot> {
    const record = this.approvals.get(String(id))
    if (record === undefined) throw new Error('该审批已处理或已过期')
    const choice = record.choices.find(entry => entry.id === choiceId)
    if (choice === undefined) throw new Error('无效的审批选项')
    const result = record.kind === 'fileChange' || record.kind === 'command'
      ? { decision: choice.decision }
      : {}
    this.approvals.delete(String(id))
    try {
      this.client.respond(record.rawId, result)
    } catch (error) {
      // Put it back if the connection vanished so the UI can show the failure.
      this.approvals.set(String(id), record)
      throw error
    }
    this.touch(true)
    return this.getSnapshot()
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    if (this.refreshAfterTurnTimer !== undefined) clearTimeout(this.refreshAfterTurnTimer)
    if (this.broadcastTimer !== undefined) clearTimeout(this.broadcastTimer)
    this.listeners.clear()
    this.approvals.clear()
    await this.client.close()
  }

  // ── state init / persistence ──────────────────────────────────────────────

  private initialState(): RuntimeState {
    const workspace = this.defaultWorkspace()
    return {
      phase: 'idle',
      ready: false,
      busy: false,
      error: null,
      settings: {
        workspace,
        model: (this.options.defaultModel ?? '').trim(),
        effort: '',
        approvalPolicy: this.options.defaultApprovalPolicy ?? DEFAULT_APPROVAL,
        sandbox: this.options.defaultSandbox ?? DEFAULT_SANDBOX,
      },
      models: [],
      account: null,
      rateLimits: null,
      rateLimitError: null,
      threads: [],
      activeThreadId: null,
      thread: null,
      turns: [],
      plan: null,
      tokenUsage: null,
      warnings: [],
    }
  }

  private defaultWorkspace(): string {
    const configured = normalizeWorkspace(this.options.defaultWorkspace)
    if (configured !== undefined && isDirectory(configured)) return configured
    let resolved: string | undefined
    try { resolved = normalizeWorkspace(this.options.resolveWorkspace?.()) } catch { /* ignore */ }
    if (resolved !== undefined && isDirectory(resolved)) return resolved
    const cwd = normalizeWorkspace(process.cwd())
    if (cwd !== undefined && isDirectory(cwd)) return cwd
    return homedir()
  }

  private loadPersisted(): void {
    let persisted: PersistedState | undefined
    try {
      if (existsSync(this.stateFile)) {
        const parsed = JSON.parse(readFileSync(this.stateFile, 'utf8')) as PersistedState
        if (parsed !== null && typeof parsed === 'object') persisted = parsed
      }
    } catch (error) {
      this.pushWarning(`读取设置失败：${describe(error)}`)
    }
    if (persisted === undefined) return
    const saved = asRecord(persisted.settings) ?? {}
    const savedWorkspace = normalizeWorkspace(saved.workspace)
    if (savedWorkspace !== undefined && isDirectory(savedWorkspace)) this.state.settings.workspace = savedWorkspace
    if (typeof saved.model === 'string') this.state.settings.model = saved.model
    if (typeof saved.effort === 'string') this.state.settings.effort = saved.effort
    if (typeof saved.approvalPolicy === 'string' && (CODEX_APPROVAL_POLICIES as readonly string[]).includes(saved.approvalPolicy)) {
      this.state.settings.approvalPolicy = saved.approvalPolicy as CodexApprovalPolicy
    }
    if (typeof saved.sandbox === 'string' && (CODEX_SANDBOX_MODES as readonly string[]).includes(saved.sandbox)) {
      this.state.settings.sandbox = saved.sandbox as CodexSandboxMode
    }
    if (typeof persisted.threadId === 'string' && persisted.threadId.length > 0
      && persisted.threadWorkspace === this.state.settings.workspace) {
      this.state.activeThreadId = persisted.threadId
    }
  }

  private persist(): void {
    try {
      mkdirSync(dirname(this.stateFile), { recursive: true })
      const threadId = this.state.activeThreadId
      const data: PersistedState = {
        version: 1,
        settings: { ...this.state.settings },
        threadId: threadId,
        threadWorkspace: threadId !== null ? this.state.settings.workspace : null,
      }
      const temp = `${this.stateFile}.tmp`
      writeFileSync(temp, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
      renameSync(temp, this.stateFile)
    } catch (error) {
      this.pushWarning(`保存设置失败：${describe(error)}`)
    }
  }

  // ── data loading ──────────────────────────────────────────────────────────

  private async loadModelsInternal(): Promise<void> {
    const result = asRecord(await this.client.request('model/list', {}))
    const data = Array.isArray(result?.data) ? result.data : []
    const models: CodexModelView[] = []
    for (const raw of data) {
      const record = asRecord(raw)
      if (record === undefined) continue
      const id = asString(record.id) ?? asString(record.model)
      if (id === undefined) continue
      const effortsRaw = Array.isArray(record.supportedReasoningEfforts) ? record.supportedReasoningEfforts : []
      const efforts = effortsRaw.map(entry => {
        const option = asRecord(entry)
        const value = asString(option?.reasoningEffort) ?? ''
        return { value, label: value, description: asString(option?.description) ?? '' }
      }).filter(entry => entry.value.length > 0)
      models.push({
        id,
        displayName: asString(record.displayName) ?? id,
        description: asString(record.description) ?? '',
        isDefault: record.isDefault === true,
        defaultEffort: asString(record.defaultReasoningEffort) ?? efforts[0]?.value ?? '',
        efforts,
      })
    }
    this.state.models = models
    this.reconcileSettings()
  }

  private currentModel(): CodexModelView | undefined {
    return this.state.models.find(model => model.id === this.state.settings.model)
      ?? this.state.models.find(model => model.isDefault)
      ?? this.state.models[0]
  }

  private ensureEffortValid(): void {
    const model = this.currentModel()
    if (model === undefined) return
    const values = model.efforts.map(entry => entry.value)
    if (this.state.settings.effort.length === 0 || (values.length > 0 && !values.includes(this.state.settings.effort))) {
      this.state.settings.effort = values.includes(model.defaultEffort) ? model.defaultEffort : (values[0] ?? '')
    }
  }

  private reconcileSettings(): void {
    if (this.state.models.length === 0) return
    if (!this.state.models.some(model => model.id === this.state.settings.model)) {
      const fallback = this.state.models.find(model => model.isDefault) ?? this.state.models[0]!
      this.state.settings.model = fallback.id
    }
    this.ensureEffortValid()
  }

  private async refreshAccountInternal(): Promise<void> {
    try {
      const accountResult = asRecord(await this.client.request('account/read', { refreshToken: false }))
      const account = asRecord(accountResult?.account)
      if (account !== undefined) {
        this.state.account = {
          type: asString(account.type) ?? 'unknown',
          email: asString(account.email) ?? null,
          planType: asString(account.planType) ?? null,
          workspaceName: asString(account.workspaceName) ?? null,
        }
      } else {
        this.state.account = null
      }
    } catch (error) {
      this.pushWarning(`读取 Codex 账号失败：${describe(error)}`)
    }
    try {
      const rateResult = asRecord(await this.client.request('account/rateLimits/read', {}))
      const snapshot = asRecord(rateResult?.rateLimits) ?? rateResult
      this.state.rateLimits = snapshot ?? null
      this.state.rateLimitError = null
    } catch (error) {
      this.state.rateLimits = null
      this.state.rateLimitError = describe(error)
    }
  }

  private async loadThreadsInternal(): Promise<void> {
    const result = asRecord(await this.client.request('thread/list', {
      limit: 30,
      cwd: this.state.settings.workspace,
      sortKey: 'updated_at',
      sortDirection: 'desc',
    }))
    const data = Array.isArray(result?.data) ? result.data : []
    const threads = data
      .map(raw => asRecord(raw))
      .filter((thread): thread is Record<string, unknown> => thread !== undefined)
      .map(summarizeThread)
      .filter(thread => thread.id.length > 0)
    // A brand-new thread may not be indexed by Codex's thread/list yet; keep
    // the active thread visible in the sidebar until the index catches up.
    if (this.state.activeThreadId !== null && this.state.thread !== null) {
      const active = this.state.thread
      if (!threads.some(thread => thread.id === active.id)) {
        threads.unshift({
          id: active.id,
          name: active.name,
          preview: active.preview,
          model: active.model,
          updatedAt: Date.now(),
          status: 'active',
        })
      }
    }
    this.state.threads = threads
  }

  private async resumeThreadInternal(threadId: string): Promise<void> {
    const result = asRecord(await this.client.request('thread/resume', { threadId }))
    const thread = asRecord(result?.thread)
    if (thread === undefined) throw new Error('Codex thread/resume 未返回线程')
    this.applyThread(thread)
    this.state.error = null
  }

  private applyThread(thread: Record<string, unknown>): void {
    this.state.activeThreadId = asString(thread.id) ?? null
    if (this.state.activeThreadId !== null) this.suppressedThreads.delete(this.state.activeThreadId)
    this.state.thread = normalizeThreadView(thread)
    if (this.state.activeThreadId !== null) {
      const summary = summarizeThread(thread)
      if (summary.id.length > 0) {
        this.state.threads = [summary, ...this.state.threads.filter(entry => entry.id !== summary.id)]
      }
    }
    this.state.turns = Array.isArray(thread.turns)
      ? thread.turns.map(raw => normalizeTurn(asRecord(raw) ?? {})).filter(turn => turn.id.length > 0)
      : []
    this.state.plan = null
    this.state.tokenUsage = null
    this.state.busy = false
    this.activeTurnId = undefined
    this.syncApprovals()
  }

  private clearActiveThread(): void {
    if (this.state.activeThreadId !== null) this.suppressedThreads.add(this.state.activeThreadId)
    this.state.activeThreadId = null
    this.state.thread = null
    this.state.turns = []
    this.state.plan = null
    this.state.tokenUsage = null
    this.state.busy = false
    this.state.error = null
    this.activeTurnId = undefined
    this.approvals.clear()
    if (this.state.ready) this.persist()
  }

  private syncApprovals(): void {
    // Approval requests are scoped to the thread/turn that asked; switching
    // threads leaves any stale request unreachable. The pending JSON-RPC
    // server request is simply never answered on a thread switch.
    this.approvals.clear()
  }

  // ── notifications ─────────────────────────────────────────────────────────

  private handleNotification(notification: CodexNotification): void {
    const params = notification.params ?? {}
    const eventThreadId = asString(params.threadId)
    if (eventThreadId !== undefined) {
      // Late events from a thread the user left (or a turn cancelled by a
      // workspace switch) must not repopulate the current transcript.
      if (this.suppressedThreads.has(eventThreadId)) return
      if (this.state.activeThreadId !== null && eventThreadId !== this.state.activeThreadId) return
    }
    switch (notification.method) {
      case 'thread/started': {
        const thread = asRecord(params.thread)
        if (thread !== undefined) {
          const id = asString(thread.id)
          const threadCwd = asString(thread.cwd)
          const stale = (id !== undefined && this.suppressedThreads.has(id))
            || (id !== this.state.activeThreadId && this.state.busy)
            || (id !== this.state.activeThreadId && threadCwd !== undefined && threadCwd !== this.state.settings.workspace)
          if (!stale) {
            if (id !== undefined && id === this.state.activeThreadId) {
              // The thread/start response or a resume already loaded this
              // thread's state; a late notification must not reset its turns.
              const view = normalizeThreadView(thread)
              if (view !== null) this.state.thread = { ...(this.state.thread ?? view), ...view }
              this.persist()
              this.scheduleThreadsRefresh()
            } else {
              this.applyThread(thread)
              this.state.thread = normalizeThreadView(thread)
              this.persist()
              this.scheduleThreadsRefresh()
            }
          }
        }
        this.touch(true)
        return
      }
      case 'turn/started': {
        const turn = asRecord(params.turn)
        if (turn !== undefined) {
          const normalized = normalizeTurn(turn)
          this.activeTurnId = normalized.id
          this.upsertTurn(normalized)
          this.state.busy = true
          this.state.plan = null
        }
        this.touch(true)
        return
      }
      case 'turn/completed': {
        const turn = asRecord(params.turn)
        if (turn !== undefined) {
          const normalized = normalizeTurn(turn)
          this.upsertTurn(normalized)
          const completedId = normalized.id
          for (const [key, approval] of this.approvals) {
            if (approval.turnId === completedId) this.approvals.delete(key)
          }
        }
        this.state.busy = false
        this.activeTurnId = undefined
        this.scheduleRefreshAfterTurn()
        this.touch(true)
        return
      }
      case 'item/started':
      case 'item/completed': {
        const item = asRecord(params.item)
        const turnId = asString(params.turnId)
        if (item !== undefined && turnId !== undefined) {
          this.upsertItem(turnId, { ...item })
          this.touch(true)
        }
        return
      }
      case 'item/agentMessage/delta': {
        const turnId = asString(params.turnId)
        const itemId = asString(params.itemId)
        const delta = asString(params.delta)
        if (turnId !== undefined && itemId !== undefined && delta !== undefined) {
          const item = this.ensureItem(turnId, itemId, 'agentMessage')
          item.text = `${asString(item.text) ?? ''}${delta}`
          this.touch()
        }
        return
      }
      case 'item/reasoning/summaryTextDelta':
      case 'item/reasoning/textDelta': {
        const turnId = asString(params.turnId)
        const itemId = asString(params.itemId)
        const delta = asString(params.delta)
        if (turnId !== undefined && itemId !== undefined && delta !== undefined) {
          const item = this.ensureItem(turnId, itemId, 'reasoning')
          const field = notification.method === 'item/reasoning/summaryTextDelta' ? 'summary' : 'content'
          const index = asNumber(notification.method === 'item/reasoning/summaryTextDelta' ? params.summaryIndex : params.contentIndex) ?? 0
          const parts = Array.isArray(item[field]) ? [...(item[field] as unknown[])] : []
          const current = typeof parts[index] === 'string' ? parts[index] as string : ''
          parts[index] = `${current}${delta}`
          item[field] = parts
          this.touch()
        }
        return
      }
      case 'item/commandExecution/outputDelta': {
        const turnId = asString(params.turnId)
        const itemId = asString(params.itemId)
        const delta = asString(params.delta)
        if (turnId !== undefined && itemId !== undefined && delta !== undefined) {
          const item = this.ensureItem(turnId, itemId, 'commandExecution')
          item.aggregatedOutput = `${asString(item.aggregatedOutput) ?? ''}${delta}`
          this.touch()
        }
        return
      }
      case 'item/fileChange/outputDelta':
      case 'item/fileChange/patchUpdated': {
        // The authoritative file list arrives through item/completed; a
        // streamed patch preview is not required to keep the transcript usable.
        return
      }
      case 'turn/plan/updated': {
        const plan = Array.isArray(params.plan)
          ? params.plan.map(entry => {
              const record = asRecord(entry) ?? {}
              return { step: asString(record.step) ?? '', status: asString(record.status) ?? 'pending' }
            })
          : []
        this.state.plan = { explanation: asString(params.explanation) ?? null, steps: plan }
        this.touch(true)
        return
      }
      case 'thread/tokenUsage/updated': {
        const usage = asRecord(params.tokenUsage)
        const total = asRecord(usage?.total)
        const last = asRecord(usage?.last)
        if (total !== undefined) {
          this.state.tokenUsage = {
            totalTokens: asNumber(total.totalTokens) ?? 0,
            lastTokens: asNumber(last?.totalTokens) ?? asNumber(total.totalTokens) ?? 0,
            inputTokens: asNumber(total.inputTokens) ?? 0,
            cachedInputTokens: asNumber(total.cachedInputTokens) ?? 0,
            outputTokens: asNumber(total.outputTokens) ?? 0,
            contextWindow: asNumber(usage?.modelContextWindow) ?? null,
          }
          this.touch()
        }
        return
      }
      case 'account/rateLimits/updated': {
        const rateLimits = asRecord(params.rateLimits)
        if (rateLimits !== undefined) {
          this.state.rateLimits = rateLimits
          this.state.rateLimitError = null
          this.touch(true)
        }
        return
      }
      case 'account/updated': {
        if (this.state.account !== null) {
          const planType = asString(params.planType)
          if (planType !== undefined) this.state.account = { ...this.state.account, planType }
          this.touch()
        }
        return
      }
      case 'thread/name/updated': {
        const name = asString(params.threadName) ?? ''
        if (this.state.thread !== null && this.state.thread.id === asString(params.threadId)) {
          this.state.thread = { ...this.state.thread, name }
        }
        const threadId = asString(params.threadId)
        if (threadId !== undefined) {
          this.state.threads = this.state.threads.map(thread => thread.id === threadId ? { ...thread, name } : thread)
        }
        this.touch(false)
        return
      }
      case 'thread/settings/updated': {
        const settings = asRecord(params.threadSettings)
        if (settings !== undefined && this.state.thread !== null) {
          const model = asString(settings.model)
          const effort = asString(settings.effort)
          this.state.thread = {
            ...this.state.thread,
            ...(model === undefined ? {} : { model }),
            ...(effort === undefined ? {} : { effort }),
          }
        }
        this.touch(false)
        return
      }
      case 'serverRequest/resolved': {
        const requestId = params.requestId
        if (typeof requestId === 'number' || typeof requestId === 'string') {
          const removed = this.approvals.delete(String(requestId))
          if (removed) this.touch(true)
        }
        return
      }
      case 'warning':
      case 'configWarning':
      case 'deprecationNotice': {
        const message = asString(params.message) ?? asString(params.summary)
        if (message !== undefined) this.pushWarning(message)
        return
      }
      case 'error': {
        const error = asRecord(params.error)
        const message = asString(error?.message) ?? 'Codex 报告了一个错误'
        this.pushWarning(message)
        return
      }
      default:
        return
    }
  }

  private handleServerRequest(request: CodexServerRequest): void {
    const view = approvalView(request)
    if (view !== undefined) {
      this.approvals.set(view.id, { ...view, rawId: request.id })
      this.touch(true)
      return
    }
    try {
      this.client.respondError(request.id, -32601, `dsh-agent-delegation: ${request.method} 暂不支持`)
    } catch { /* connection closed */ }
    this.pushWarning(`Codex 请求了暂不支持的交互：${request.method}`)
  }

  private handleExit(reason: string): void {
    this.state.ready = false
    this.state.phase = 'error'
    this.state.error = reason
    this.state.busy = false
    this.activeTurnId = undefined
    this.restoreAttempted = false
    this.approvals.clear()
    this.pushWarning(reason)
    this.touch(true)
  }

  private scheduleThreadsRefresh(): void {
    void this.loadThreadsInternal().then(() => this.touch(false)).catch(() => undefined)
  }

  private scheduleRefreshAfterTurn(): void {
    if (this.refreshAfterTurnTimer !== undefined) clearTimeout(this.refreshAfterTurnTimer)
    this.refreshAfterTurnTimer = setTimeout(() => {
      this.refreshAfterTurnTimer = undefined
      void Promise.allSettled([this.loadThreadsInternal(), this.refreshAccountInternal()])
        .then(() => this.touch(false))
    }, 50)
    this.refreshAfterTurnTimer.unref?.()
  }

  // ── turn/item helpers ─────────────────────────────────────────────────────

  private upsertTurn(turn: CodexTurnView): void {
    const index = this.state.turns.findIndex(entry => entry.id === turn.id)
    if (index < 0) {
      this.state.turns.push(turn)
      return
    }
    const existing = this.state.turns[index]!
    // `turn/completed` carries a summary item list; never drop the user
    // message, commentary, command cards and other streamed items already
    // collected for this turn. Merge by item id instead of replacing.
    const items = [...existing.items]
    for (const item of turn.items) {
      const id = asString(item.id)
      const at = id === undefined ? -1 : items.findIndex(entry => entry.id === id)
      if (at >= 0) items[at] = item
      else items.push(item)
    }
    this.state.turns[index] = { ...existing, ...turn, items }
  }

  private ensureTurn(turnId: string): CodexTurnView {
    let turn = this.state.turns.find(entry => entry.id === turnId)
    if (turn === undefined) {
      turn = { id: turnId, status: 'inProgress', error: null, items: [] }
      this.state.turns.push(turn)
    }
    return turn
  }

  private upsertItem(turnId: string, item: Record<string, unknown>): void {
    const turn = this.ensureTurn(turnId)
    const id = asString(item.id)
    if (id === undefined) {
      turn.items.push(item)
      return
    }
    const index = turn.items.findIndex(entry => entry.id === id)
    if (index >= 0) turn.items[index] = item
    else turn.items.push(item)
  }

  private ensureItem(turnId: string, itemId: string, type: string): Record<string, unknown> {
    const turn = this.ensureTurn(turnId)
    let index = turn.items.findIndex(entry => entry.id === itemId)
    if (index < 0) {
      const placeholder: Record<string, unknown> = { id: itemId, type }
      if (type === 'agentMessage') placeholder.text = ''
      if (type === 'reasoning') { placeholder.summary = []; placeholder.content = [] }
      if (type === 'commandExecution') placeholder.aggregatedOutput = ''
      turn.items.push(placeholder)
      index = turn.items.length - 1
    }
    return turn.items[index]!
  }

  private pushWarning(message: string): void {
    const trimmed = message.trim()
    if (trimmed.length === 0) return
    if (this.state.warnings[this.state.warnings.length - 1] === trimmed) return
    this.state.warnings = [...this.state.warnings.slice(-(MAX_WARNINGS - 1)), trimmed]
    this.touch(false)
  }

  // ── broadcast ─────────────────────────────────────────────────────────────

  private touch(immediate = false): void {
    this.revision += 1
    if (this.listeners.size === 0) return
    if (immediate) {
      this.flushBroadcast()
      return
    }
    if (this.broadcastTimer !== undefined) return
    const elapsed = Date.now() - this.lastBroadcastAt
    const delay = Math.max(0, this.broadcastMs - elapsed)
    this.broadcastTimer = setTimeout(() => {
      this.broadcastTimer = undefined
      this.flushBroadcast()
    }, delay)
    this.broadcastTimer.unref?.()
  }

  private flushBroadcast(): void {
    if (this.broadcastTimer !== undefined) {
      clearTimeout(this.broadcastTimer)
      this.broadcastTimer = undefined
    }
    this.lastBroadcastAt = Date.now()
    const snapshot = this.getSnapshot()
    for (const listener of this.listeners) {
      try { listener(snapshot) } catch { /* subscriber went away */ }
    }
  }
}

export { defaultStateFile }
