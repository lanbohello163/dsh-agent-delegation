import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import type { CodexLoggerLike } from './codex-appserver.js'
import { resolveMuseBinary } from './muse-run.js'

/**
 * Stateful host service for the Muse chat page. It drives the official
 * `@muse-code/sdk` (Muse Session Protocol) over one long-lived `muse serve`
 * child: one active session, persistent multi-turn, streaming turn items and
 * deltas, user-only approvals, subscription usage, model/effort selection and
 * a saved settings menu.
 */

export const MUSE_APPROVAL_MODES = ['onRequest', 'promptUnmatched', 'allowAll', 'denyUnmatched'] as const
export type MuseChatApprovalMode = (typeof MUSE_APPROVAL_MODES)[number]

export interface MuseChatSettings {
  workspace: string
  model: string
  effort: string
  approvalPolicy: MuseChatApprovalMode
  /** Muse has no Codex-style sandbox modes; this is always 'trusted'. */
  sandbox: string
}

export interface MuseChatModelView {
  id: string
  displayName: string
  description: string
  isDefault: boolean
  defaultEffort: string
  efforts: Array<{ value: string; label: string; description: string }>
}

export interface MuseChatThreadSummary {
  id: string
  name: string
  preview: string
  model: string | null
  updatedAt: number
  status: string
}

export interface MuseChatTurnView {
  id: string
  status: string
  error: string | null
  items: Array<Record<string, unknown>>
}

export interface MuseChatApprovalView {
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
  choices: Array<{ id: string; label: string; decision: unknown }>
  createdAt: number
}

export interface MuseChatTokenUsageView {
  totalTokens: number
  lastTokens: number
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  contextWindow: number | null
}

export interface MuseChatSnapshot {
  revision: number
  phase: 'idle' | 'starting' | 'ready' | 'error'
  ready: boolean
  busy: boolean
  error: string | null
  settings: MuseChatSettings
  models: MuseChatModelView[]
  account: { type: string; email: string | null; planType: string | null; workspaceName?: string | null } | null
  rateLimits: Record<string, unknown> | null
  rateLimitError: string | null
  threads: MuseChatThreadSummary[]
  activeThreadId: string | null
  thread: { id: string; name: string; preview: string; model: string | null; effort: string | null; cwd: string | null } | null
  turns: MuseChatTurnView[]
  approvals: MuseChatApprovalView[]
  plan: null
  tokenUsage: MuseChatTokenUsageView | null
  warnings: string[]
  updatedAt: number
}

export interface MuseTurnLike {
  turnId: string
  items?: () => AsyncIterable<Record<string, unknown>>
  deltas?: () => AsyncIterable<Record<string, unknown>>
  completed: Promise<unknown>
  interrupt?: (options?: Record<string, unknown>) => Promise<unknown>
}

export interface MuseSessionLike {
  sessionId: string
  modelId?: string | null
  name?: string
  title?: string
  firstUserPrompt?: string
  workspaceRoot?: string | null
  updatedAt?: string
  fold?: unknown
  onApproval?: (handler: (request: Record<string, unknown>) => Promise<{ choiceId: string }>) => void
  onApprovalError?: (handler: (failure: unknown) => void) => void
  sendUserTurn: (options: Record<string, unknown>) => Promise<MuseTurnLike>
  setModel?: (selection: Record<string, unknown>) => Promise<unknown>
  setReasoningEffort?: (effort: string) => Promise<unknown>
  setApprovalMode?: (mode: string) => Promise<unknown>
  leave?: (options?: Record<string, unknown>) => Promise<unknown>
}

export interface MuseClientLike {
  startSession(options: Record<string, unknown>): Promise<MuseSessionLike>
  resumeSession(options: Record<string, unknown>): Promise<{ session?: MuseSessionLike; history?: { items?: unknown[] | null }; lastTurn?: Record<string, unknown>; [key: string]: unknown }>
  listModels(options?: Record<string, unknown>): Promise<{ models?: Array<Record<string, unknown>> }>
  listSessions(options?: Record<string, unknown>): Promise<{ sessions?: Array<Record<string, unknown>> }>
  readUsage(): Promise<{ usage?: Record<string, unknown> }>
  close(): Promise<void>
  closed?: Promise<void>
}

export interface MuseChatServiceOptions {
  museCommand?: string
  defaultWorkspace?: string
  defaultModel?: string
  defaultApprovalPolicy?: MuseChatApprovalMode
  resolveWorkspace?: () => string | undefined
  stateFile?: string
  logger?: CodexLoggerLike
  broadcastMs?: number
  /** Test seam: replace `MuseClient.spawn`. */
  createClient?: (options: { museBin?: string; workspace: string }) => Promise<MuseClientLike>
}

interface PendingApproval {
  view: MuseChatApprovalView
  choiceIds: Map<string, string>
  resolve: (value: { choiceId: string }) => void
}

interface RuntimeState {
  phase: MuseChatSnapshot['phase']
  ready: boolean
  busy: boolean
  error: string | null
  settings: MuseChatSettings
  models: MuseChatModelView[]
  account: MuseChatSnapshot['account']
  rateLimits: Record<string, unknown> | null
  rateLimitError: string | null
  threads: MuseChatThreadSummary[]
  activeThreadId: string | null
  thread: MuseChatSnapshot['thread']
  turns: MuseChatTurnView[]
  tokenUsage: MuseChatTokenUsageView | null
  warnings: string[]
}

interface PersistedState {
  version: 1
  settings?: Partial<MuseChatSettings>
  sessionId?: string | null
  sessionWorkspace?: string | null
}

const DEFAULT_APPROVAL: MuseChatApprovalMode = 'onRequest'
const MAX_WARNINGS = 30

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function asRecord(value: unknown): Record<string, any> | undefined {
  return typeof value === 'object' && value !== null ? value as Record<string, any> : undefined
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function isDirectory(path: string): boolean {
  try { return statSync(path).isDirectory() } catch { return false }
}

function normalizeWorkspace(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (trimmed.length === 0) return undefined
  try { return resolve(trimmed) } catch { return undefined }
}

function capText(text: string, max: number): string {
  if (text.length <= max) return text
  return `${text.slice(0, max)}\n…（已截断）`
}

function mapStatus(status: unknown): string {
  if (status === 'inProgress') return 'inProgress'
  if (status === 'completed') return 'completed'
  if (status === 'failed' || status === 'timedOut') return 'failed'
  if (status === 'cancelled') return 'cancelled'
  if (status === 'rejected') return 'declined'
  return typeof status === 'string' ? status : 'completed'
}

function defaultStateFile(): string {
  return join(homedir(), '.dsh', 'agent-delegation-muse.json')
}

function trimItem(item: Record<string, unknown>): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...item }
  if (typeof copy.text === 'string' && copy.text.length > 80_000) copy.text = capText(copy.text, 80_000)
  if (typeof copy.aggregatedOutput === 'string' && copy.aggregatedOutput.length > 32_000) copy.aggregatedOutput = capText(copy.aggregatedOutput, 32_000)
  if (typeof copy.command === 'string' && copy.command.length > 8_000) copy.command = capText(copy.command, 8_000)
  return copy
}

function effortsFromModel(raw: Record<string, any>): Array<{ value: string; label: string; description: string }> {
  const described = Array.isArray(raw.reasoningEffortVariants) ? raw.reasoningEffortVariants : undefined
  if (described !== undefined && described.length > 0) {
    const mapped = described.map((entry: unknown) => {
      if (typeof entry === 'string') return { value: entry, label: entry, description: '' }
      const record = asRecord(entry) ?? {}
      const value = asString(record.tier) ?? asString(record.reasoningEffort) ?? ''
      return { value, label: value, description: asString(record.description) ?? '' }
    }).filter((entry: { value: string }) => entry.value.length > 0)
    if (mapped.length > 0) return mapped
  }
  const variants = raw.variants ?? raw.reasoningEffortVariants
  if (Array.isArray(variants)) {
    return variants.map((entry: unknown) => typeof entry === 'string'
      ? { value: entry, label: entry, description: '' }
      : (() => {
          const record = asRecord(entry) ?? {}
          const value = asString(record.tier) ?? asString(record.value) ?? ''
          return { value, label: value, description: asString(record.description) ?? '' }
        })()).filter((entry: { value: string }) => entry.value.length > 0)
  }
  return []
}

export class MuseChatService {
  private readonly options: MuseChatServiceOptions
  private readonly stateFile: string
  private readonly broadcastMs: number
  private readonly listeners = new Set<(snapshot: MuseChatSnapshot) => void>()
  private readonly pendingApprovals = new Map<string, PendingApproval>()
  private readonly rawItems = new Map<string, Record<string, any>>()
  private readonly suppressedSessions = new Set<string>()
  private readonly rawModels = new Map<string, Record<string, any>>()
  private state: RuntimeState
  private revision = 0
  private client: MuseClientLike | undefined
  private session: MuseSessionLike | undefined
  private activeTurn: MuseTurnLike | undefined
  private activeTurnId: string | undefined
  private ensurePromise: Promise<void> | undefined
  private refreshTimer: ReturnType<typeof setTimeout> | undefined
  private broadcastTimer: ReturnType<typeof setTimeout> | undefined
  private lastBroadcastAt = 0
  private disposed = false
  private restoreAttempted = false
  private itemCounter = 0
  private readonly now: () => number

  constructor(options: MuseChatServiceOptions = {}) {
    this.options = options
    this.now = () => Date.now()
    this.stateFile = options.stateFile ?? defaultStateFile()
    this.broadcastMs = options.broadcastMs ?? 80
    this.state = this.initialState()
    this.loadPersisted()
  }

  // ── public API ────────────────────────────────────────────────────────────

  getSnapshot(): MuseChatSnapshot {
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
      approvals: [...this.pendingApprovals.values()].map(entry => entry.view),
      plan: null,
      tokenUsage: this.state.tokenUsage,
      warnings: this.state.warnings,
      updatedAt: this.now(),
    }
  }

  subscribe(listener: (snapshot: MuseChatSnapshot) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  async ensureReady(): Promise<void> {
    if (this.disposed) throw new Error('Muse 服务已关闭')
    if (this.state.ready && this.client !== undefined) return
    if (this.ensurePromise !== undefined) return this.ensurePromise
    this.ensurePromise = this.ensureReadyInternal().finally(() => { this.ensurePromise = undefined })
    return this.ensurePromise
  }

  private async ensureReadyInternal(): Promise<void> {
      this.state.phase = 'starting'
    this.state.error = null
    this.touch(true)
    try {
      if (this.client !== undefined) {
        const old = this.client
        this.client = undefined
        try { await old.close() } catch { /* stale client */ }
      }
      this.client = await this.createClient()
      const connectedClient = this.client
      connectedClient.closed?.then(() => {
        if (this.client === connectedClient) this.handleClientClosed()
      }).catch(() => undefined)
      await Promise.allSettled([
        this.refreshUsageInternal(),
        this.loadModelsInternal(),
        this.loadThreadsInternal(),
      ])
      this.reconcileSettings()
      if (!this.restoreAttempted) {
        this.restoreAttempted = true
        if (this.state.activeThreadId !== null) {
          try {
            await this.resumeSessionInternal(this.state.activeThreadId)
          } catch (error) {
            this.pushWarning(`无法恢复上次的 Muse 会话：${describe(error)}`)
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

  private async createClient(): Promise<MuseClientLike> {
    if (this.options.createClient !== undefined) {
      return this.options.createClient({ ...(this.options.museCommand === undefined ? {} : { museBin: this.options.museCommand }), workspace: this.state.settings.workspace })
    }
    let sdk: typeof import('@muse-code/sdk')
    try {
      sdk = await import('@muse-code/sdk')
    } catch (error) {
      throw new Error(`无法加载 @muse-code/sdk：${describe(error)}`)
    }
    const museBin = resolveMuseBinary(this.options.museCommand)
    const client = await sdk.MuseClient.spawn({
      ...(museBin === undefined ? {} : { museBin }),
      args: ['serve', '--trust-workspace'],
      cwd: this.state.settings.workspace,
      env: { ...process.env },
      clientInfo: { name: 'dsh_agent_delegation', version: '0.3.2' },
      capabilities: { experimentalApi: true },
      onStderr: (chunk: string) => { this.options.logger?.warn?.('agent-delegation: muse stderr: ' + chunk.slice(0, 300)) },
    } as never)
    return client as unknown as MuseClientLike
  }

  async refresh(): Promise<MuseChatSnapshot> {
    await this.ensureReady()
    await Promise.allSettled([
      this.refreshUsageInternal(),
      this.loadModelsInternal(),
      this.loadThreadsInternal(),
    ])
    this.reconcileSettings()
    this.touch(true)
    return this.getSnapshot()
  }

  async saveSettings(patch: Partial<MuseChatSettings>): Promise<MuseChatSnapshot> {
    if (patch.workspace !== undefined) {
      const workspace = normalizeWorkspace(patch.workspace)
      if (workspace === undefined || !isDirectory(workspace)) throw new Error('工作目录不存在或不是文件夹')
      if (workspace !== this.state.settings.workspace) {
        if (this.state.busy) throw new Error('Muse 正在回复，请等待结束或先停止后再切换工作区')
        this.state.settings.workspace = workspace
        this.clearActiveThread()
        if (this.state.ready) await this.loadThreadsInternal().catch(() => undefined)
      }
    }
    if (patch.model !== undefined) {
      if (this.state.models.length > 0 && !this.state.models.some(model => model.id === patch.model)) {
        throw new Error(`未知的 Muse 模型：${patch.model}`)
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
      if (!(MUSE_APPROVAL_MODES as readonly string[]).includes(patch.approvalPolicy)) throw new Error('无效的 Muse 审批模式')
      this.state.settings.approvalPolicy = patch.approvalPolicy
      if (this.session !== undefined && this.state.ready) {
        try { await this.session.setApprovalMode?.(patch.approvalPolicy) } catch (error) { this.pushWarning(`更新 Muse 审批模式失败：${describe(error)}`) }
      }
    }
    this.persist()
    this.touch(true)
    return this.getSnapshot()
  }

  async newThread(): Promise<MuseChatSnapshot> {
    if (this.state.busy) throw new Error('Muse 正在回复，请等待结束或先停止')
    await this.ensureReady().catch(() => undefined)
    this.clearActiveThread()
    this.persist()
    this.touch(true)
    return this.getSnapshot()
  }

  async selectThread(threadId: string): Promise<MuseChatSnapshot> {
    if (this.state.busy) throw new Error('Muse 正在回复，请等待结束或先停止')
    await this.ensureReady()
    const id = threadId.trim()
    if (id.length === 0) throw new Error('缺少 sessionId')
    await this.resumeSessionInternal(id)
    this.persist()
    this.touch(true)
    return this.getSnapshot()
  }

  async send(text: string): Promise<{ threadId: string; turnId: string }> {
    const prompt = text.trim()
    if (prompt.length === 0) throw new Error('请输入要发送给 Muse 的内容')
    await this.ensureReady()
    if (this.state.busy) throw new Error('Muse 正在回复，请等待结束或点击停止')
    const settings = this.state.settings
    try {
      if (this.session === undefined) {
        const created = await this.client!.startSession({
          workspaceRoot: settings.workspace,
          approvalMode: settings.approvalPolicy,
          ...(settings.model.length > 0 ? { modelId: settings.model } : {}),
        })
        this.attachSession(created)
        this.state.activeThreadId = created.sessionId
        this.state.thread = this.threadViewFromSession(created)
        this.state.turns = []
        this.state.tokenUsage = null
        this.rememberSession(created)
        this.persist()
        if (this.state.models.length === 0) {
          await this.loadModelsInternal(created.sessionId).catch((error: unknown) => {
            this.pushWarning(`读取 Muse 模型列表失败：${describe(error)}`)
          })
        }
      }
      if (this.session === undefined) throw new Error('Muse 会话创建失败')
      await this.applySettingsToSession(this.session, settings)
    } catch (error) {
      this.state.busy = false
      this.state.error = this.withLoginHint(describe(error))
      this.touch(true)
      throw error
    }
    this.state.error = null
    this.state.busy = true
    this.touch(true)
    try {
      const turn = await this.session.sendUserTurn({ input: [{ type: 'text', text: prompt }] })
      this.activeTurn = turn
      this.activeTurnId = turn.turnId
      this.upsertTurn({ id: turn.turnId, status: 'inProgress', error: null, items: [] })
      this.touch(true)
      void this.followTurn(turn, this.session)
      return { threadId: this.session.sessionId, turnId: turn.turnId }
    } catch (error) {
      this.state.busy = false
      this.state.error = this.withLoginHint(describe(error))
      this.touch(true)
      throw error
    }
  }

  async interrupt(): Promise<MuseChatSnapshot> {
    if (!this.state.busy || this.activeTurn === undefined) throw new Error('当前没有正在运行的 Muse 回合')
    this.settlePendingApprovals()
    try {
      await this.activeTurn.interrupt?.()
    } catch (error) {
      this.pushWarning(`停止 Muse 回合失败：${describe(error)}`)
      throw error
    }
    this.touch(true)
    return this.getSnapshot()
  }

  async answerApproval(id: string, choiceId: string): Promise<MuseChatSnapshot> {
    const pending = this.pendingApprovals.get(String(id))
    if (pending === undefined) throw new Error('该审批已处理或已过期')
    const original = pending.choiceIds.get(choiceId)
    if (original === undefined) throw new Error('无效的审批选项')
    this.pendingApprovals.delete(String(id))
    pending.resolve({ choiceId: original })
    this.touch(true)
    return this.getSnapshot()
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    if (this.refreshTimer !== undefined) clearTimeout(this.refreshTimer)
    if (this.broadcastTimer !== undefined) clearTimeout(this.broadcastTimer)
    this.listeners.clear()
    this.settlePendingApprovals()
    const client = this.client
    this.client = undefined
    this.session = undefined
    this.activeTurn = undefined
    if (client !== undefined) {
      try { await client.close() } catch { /* best effort */ }
    }
  }

  // ── state / persistence ───────────────────────────────────────────────────

  private initialState(): RuntimeState {
    return {
      phase: 'idle', ready: false, busy: false, error: null,
      settings: {
        workspace: this.defaultWorkspace(),
        model: (this.options.defaultModel ?? '').trim(),
        effort: '',
        approvalPolicy: this.options.defaultApprovalPolicy ?? DEFAULT_APPROVAL,
        sandbox: 'trusted',
      },
      models: [], account: null, rateLimits: null, rateLimitError: null,
      threads: [], activeThreadId: null, thread: null, turns: [], tokenUsage: null, warnings: [],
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
      this.pushWarning(`读取 Muse 设置失败：${describe(error)}`)
    }
    if (persisted === undefined) return
    const saved = asRecord(persisted.settings) ?? {}
    const savedWorkspace = normalizeWorkspace(saved.workspace)
    if (savedWorkspace !== undefined && isDirectory(savedWorkspace)) this.state.settings.workspace = savedWorkspace
    if (typeof saved.model === 'string') this.state.settings.model = saved.model
    if (typeof saved.effort === 'string') this.state.settings.effort = saved.effort
    if (typeof saved.approvalPolicy === 'string' && (MUSE_APPROVAL_MODES as readonly string[]).includes(saved.approvalPolicy)) {
      this.state.settings.approvalPolicy = saved.approvalPolicy as MuseChatApprovalMode
    }
    if (typeof persisted.sessionId === 'string' && persisted.sessionId.length > 0
      && persisted.sessionWorkspace === this.state.settings.workspace) {
      this.state.activeThreadId = persisted.sessionId
    }
  }

  private persist(): void {
    try {
      mkdirSync(dirname(this.stateFile), { recursive: true })
      const sessionId = this.state.activeThreadId
      const data: PersistedState = {
        version: 1,
        settings: { ...this.state.settings },
        sessionId,
        sessionWorkspace: sessionId !== null ? this.state.settings.workspace : null,
      }
      const temp = `${this.stateFile}.tmp`
      writeFileSync(temp, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
      renameSync(temp, this.stateFile)
    } catch (error) {
      this.pushWarning(`保存 Muse 设置失败：${describe(error)}`)
    }
  }

  // ── loading ───────────────────────────────────────────────────────────────

  private async refreshUsageInternal(): Promise<void> {
    try {
      const result = asRecord(await this.client!.readUsage())
      const usage = asRecord(result?.usage)
      if (usage === undefined) {
        this.state.rateLimits = null
        this.state.rateLimitError = 'Muse 没有返回订阅额度（请确认已登录 Muse Code）'
        return
      }
      const window = asRecord(usage.window) ?? {}
      const weekly = asRecord(usage.weekly) ?? {}
      const tier = asString(usage.tier) ?? null
      this.state.account = { type: 'muse', email: null, planType: tier }
      this.state.rateLimits = {
        limitId: 'muse',
        planType: tier,
        primary: {
          usedPercent: asNumber(window.usedPercent) ?? 0,
          windowDurationMins: asNumber(window.windowDurationMins) ?? 300,
          resetsAt: Math.floor((asNumber(window.resetsAtMs) ?? 0) / 1000),
        },
        secondary: {
          usedPercent: asNumber(weekly.usedPercent) ?? 0,
          windowDurationMins: 10080,
          resetsAt: Math.floor((asNumber(weekly.resetsAtMs) ?? 0) / 1000),
        },
      }
      this.state.rateLimitError = null
    } catch (error) {
      this.state.rateLimits = null
      this.state.rateLimitError = describe(error)
    }
  }

  private async loadModelsInternal(sessionId?: string): Promise<void> {
    const result = asRecord(await this.client!.listModels(sessionId === undefined ? {} : { sessionId }))
    const data = Array.isArray(result?.models) ? result.models : []
    const models: MuseChatModelView[] = []
    this.rawModels.clear()
    for (const rawValue of data) {
      const raw = asRecord(rawValue)
      if (raw === undefined) continue
      const id = asString(raw.modelId)
      if (id === undefined) continue
      this.rawModels.set(id, raw)
      const efforts = effortsFromModel(raw)
      const defaultEffort = asString(raw.defaultReasoningEffort) ?? efforts[0]?.value ?? ''
      models.push({
        id,
        displayName: asString(raw.displayLabel) ?? id,
        description: asString(raw.description) ?? '',
        isDefault: raw.isDefault === true,
        defaultEffort,
        efforts: efforts.length > 0 ? efforts : (defaultEffort.length > 0 ? [{ value: defaultEffort, label: defaultEffort, description: '' }] : []),
      })
    }
    if (models.length > 0) this.state.models = models
    this.reconcileSettings()
  }

  private currentModel(): MuseChatModelView | undefined {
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

  private async loadThreadsInternal(): Promise<void> {
    const result = asRecord(await this.client!.listSessions({
      workspaceRoot: this.state.settings.workspace,
      limit: 30,
      sort: 'updated',
    }))
    const sessions = Array.isArray(result?.sessions) ? result.sessions : []
    const threads: MuseChatThreadSummary[] = []
    for (const rawValue of sessions) {
      const raw = asRecord(rawValue)
      if (raw === undefined) continue
      const id = asString(raw.sessionId)
      if (id === undefined) continue
      threads.push({
        id,
        name: asString(raw.name) ?? asString(raw.title) ?? asString(raw.generatedName) ?? '',
        preview: asString(raw.firstUserPrompt) ?? asString(raw.title) ?? '',
        model: asString(raw.modelId) ?? null,
        updatedAt: Date.parse(asString(raw.updatedAt) ?? '') || this.now(),
        status: raw.activeTurnId != null ? 'active' : 'idle',
      })
    }
    if (this.state.activeThreadId !== null && !threads.some(thread => thread.id === this.state.activeThreadId) && this.state.thread !== null) {
      threads.unshift({
        id: this.state.activeThreadId,
        name: this.state.thread.name,
        preview: this.state.thread.preview,
        model: this.state.thread.model,
        updatedAt: this.now(),
        status: 'active',
      })
    }
    this.state.threads = threads
  }

  // ── session / turn handling ───────────────────────────────────────────────

  private attachSession(session: MuseSessionLike): void {
    this.session = session
    session.onApproval?.(async (request) => await this.handleApprovalRequest(request))
    session.onApprovalError?.((failure) => {
      this.pushWarning(`Muse 审批提交失败：${describe(failure)}`)
    })
  }

  private async applySettingsToSession(session: MuseSessionLike, settings: MuseChatSettings): Promise<void> {
    if (settings.model.length > 0 && typeof session.setModel === 'function') {
      const raw = this.rawModels.get(settings.model)
      await session.setModel({
        modelId: settings.model,
        ...(raw?.providerId !== undefined ? { providerId: raw.providerId } : {}),
        ...(raw?.profileId !== undefined ? { profileId: raw.profileId } : {}),
        ...(raw?.displayLabel !== undefined ? { displayLabel: raw.displayLabel } : {}),
      })
    }
    if (settings.effort.length > 0 && typeof session.setReasoningEffort === 'function') {
      await session.setReasoningEffort(settings.effort)
    }
    if (typeof session.setApprovalMode === 'function') {
      await session.setApprovalMode(settings.approvalPolicy)
    }
  }

  private threadViewFromSession(session: MuseSessionLike): MuseChatSnapshot['thread'] {
    return {
      id: session.sessionId,
      name: session.name ?? session.title ?? '',
      preview: session.firstUserPrompt ?? session.title ?? '',
      model: session.modelId ?? null,
      effort: this.state.settings.effort || null,
      cwd: session.workspaceRoot ?? this.state.settings.workspace,
    }
  }

  private rememberSession(session: MuseSessionLike): void {
    const thread: MuseChatThreadSummary = {
      id: session.sessionId,
      name: session.name ?? session.title ?? '',
      preview: session.firstUserPrompt ?? session.title ?? '',
      model: session.modelId ?? null,
      updatedAt: this.now(),
      status: 'active',
    }
    this.suppressedSessions.delete(session.sessionId)
    this.state.threads = [thread, ...this.state.threads.filter(entry => entry.id !== session.sessionId)]
  }

  private async resumeSessionInternal(sessionId: string): Promise<void> {
    const result = asRecord(await this.client!.resumeSession({ sessionId })) ?? {}
    const session = asRecord(result.session) as unknown as MuseSessionLike | undefined
    if (session === undefined) throw new Error('Muse session/resume 未返回会话')
    this.attachSession(session)
    this.state.activeThreadId = session.sessionId
    this.suppressedSessions.delete(session.sessionId)
    this.session = session
    this.state.thread = this.threadViewFromSession(session)
    if (this.state.models.length === 0) {
      await this.loadModelsInternal(session.sessionId).catch((error: unknown) => {
        this.pushWarning(`读取 Muse 模型列表失败：${describe(error)}`)
      })
    }
    this.state.turns = this.turnsFromResume(result, session)
    this.state.tokenUsage = null
    this.state.busy = false
    this.activeTurnId = undefined
    this.activeTurn = undefined
    this.state.error = null
    this.rememberSession(session)
  }

  private turnsFromResume(result: Record<string, any>, session: MuseSessionLike): MuseChatTurnView[] {
    let items: unknown[] | undefined
    const history = asRecord(result.history)
    if (Array.isArray(history?.items)) items = history.items
    if (items === undefined) {
      const fold = asRecord(session.fold)
      const store = fold?.items
      if (store !== undefined && typeof store.list === 'function') items = store.list()
      else if (Array.isArray(store)) items = store
    }
    if (items === undefined) return []
    this.rawItems.clear()
    const turns = new Map<string, MuseChatTurnView>()
    const lastTurn = asRecord(result.lastTurn)
    for (const rawValue of items) {
      const raw = asRecord(rawValue)
      if (raw === undefined) continue
      const itemId = asString(raw.itemId) ?? `history-${this.itemCounter++}`
      const turnId = asString(raw.turnId) ?? asString(lastTurn?.turnId) ?? 'history'
      this.rawItems.set(itemId, raw)
      let turn = turns.get(turnId)
      if (turn === undefined) {
        turn = { id: turnId, status: 'completed', error: null, items: [] }
        turns.set(turnId, turn)
      }
      const view = this.museItemToView(raw, itemId, turnId)
      turn.items.push(view)
      if (view.status === 'inProgress' && session.sessionId === this.state.activeThreadId) {
        // History is normally terminal; keep anything odd marked as in-progress.
        turn.status = 'inProgress'
      }
    }
    if (lastTurn !== undefined) {
      const turnId = asString(lastTurn.turnId)
      const turn = turnId === undefined ? undefined : turns.get(turnId)
      if (turn !== undefined) {
        if (lastTurn.terminal === 'failed') {
          turn.status = 'failed'
          turn.error = asString(asRecord(lastTurn.error)?.message) ?? 'Muse 回合失败'
        } else if (lastTurn.terminal === 'cancelled') {
          turn.status = 'interrupted'
        }
      }
    }
    return [...turns.values()]
  }

  private async followTurn(turn: MuseTurnLike, _session: MuseSessionLike): Promise<void> {
    const turnId = turn.turnId
    let itemsTask: Promise<void> = Promise.resolve()
    let deltasTask: Promise<void> = Promise.resolve()
    try {
      if (typeof turn.items === 'function') {
        itemsTask = (async () => {
          try {
            for await (const raw of turn.items!()) {
              const record = asRecord(raw)
              if (record !== undefined) this.applyMuseItem(turnId, record)
            }
          } catch (error) {
            this.pushWarning(`读取 Muse 输出失败：${describe(error)}`)
          }
        })()
      }
      if (typeof turn.deltas === 'function') {
        deltasTask = (async () => {
          try {
            for await (const raw of turn.deltas!()) {
              const record = asRecord(raw)
              if (record !== undefined) this.applyMuseDelta(turnId, record)
            }
          } catch (error) {
            this.pushWarning(`读取 Muse 流式输出失败：${describe(error)}`)
          }
        })()
      }
      const outcome = await turn.completed
      await Promise.race([
        Promise.allSettled([itemsTask, deltasTask]),
        new Promise<void>(resolve => { const timer = setTimeout(resolve, 1_500); timer.unref?.() }),
      ])
      this.finishTurn(turnId, outcome)
    } catch (error) {
      await Promise.allSettled([itemsTask, deltasTask])
      this.finishTurnWithError(turnId, describe(error))
    }
  }

  private finishTurn(turnId: string, outcomeValue: unknown): void {
    const outcome = asRecord(outcomeValue) ?? {}
    let status = 'completed'
    let error: string | null = null
    let usage: Record<string, any> | undefined
    if (outcome.kind === 'completed') {
      const params = asRecord(outcome.params) ?? {}
      usage = asRecord(params.usage)
      if (params.terminal === 'failed') {
        status = 'failed'
        error = this.withLoginHint(asString(asRecord(params.error)?.message) ?? asString(params.reason) ?? 'Muse 回合失败')
      } else if (params.terminal === 'cancelled') {
        status = 'interrupted'
      }
    } else if (outcome.kind === 'unqueued') {
      status = 'interrupted'
      error = 'Muse 回合在开始前被取消'
    } else {
      status = 'failed'
      error = 'Muse 回合异常结束'
    }
    this.applyTurnTerminal(turnId, status, error, usage)
  }

  private finishTurnWithError(turnId: string, message: string): void {
    this.applyTurnTerminal(turnId, 'failed', message, undefined)
  }

  private applyTurnTerminal(turnId: string, status: string, error: string | null, usage?: Record<string, any>): void {
    const turn = this.state.turns.find(entry => entry.id === turnId)
    if (turn !== undefined) {
      turn.status = status
      turn.error = error
    }
    if (usage !== undefined) {
      const inputTokens = asNumber(usage.inputTokens) ?? 0
      const outputTokens = asNumber(usage.outputTokens) ?? 0
      const contextWindow = asNumber(this.currentModelRaw()?.contextLimit) ?? null
      this.state.tokenUsage = {
        totalTokens: inputTokens + outputTokens,
        lastTokens: inputTokens + outputTokens,
        inputTokens,
        cachedInputTokens: asNumber(usage.cachedTokens) ?? 0,
        outputTokens,
        contextWindow,
      }
    }
    this.state.busy = false
    this.activeTurnId = undefined
    this.activeTurn = undefined
    this.state.error = status === 'failed' ? error : null
    this.settlePendingApprovals()
    this.scheduleAfterTurn()
    this.touch(true)
  }

  private currentModelRaw(): Record<string, any> | undefined {
    return this.rawModels.get(this.state.settings.model)
  }

  private withLoginHint(message: string): string {
    if (/not logged in|run \/login|authRequired|no credential/i.test(message) && !/muse login/.test(message)) {
      return `${message} 请在本机终端运行 \`muse login\` 完成 Meta 账号登录后再试。`
    }
    return message
  }

  private museItemToView(raw: Record<string, any>, itemId: string, turnId: string): Record<string, any> {
    const kind = asString(raw.kind) ?? 'systemNotice'
    const status = mapStatus(raw.status)
    const base = { id: itemId, turnId, status }
    if (kind === 'userMessage') {
      const text = asString(raw.text) ?? asString(raw.visibleOutput) ?? ''
      return { ...base, type: 'userMessage', content: [{ type: 'text', text }] }
    }
    if (kind === 'agentMessage') {
      return {
        ...base,
        type: 'agentMessage',
        text: asString(raw.text) ?? '',
        phase: raw.messagePhase === 'commentary' ? 'commentary' : 'final_answer',
      }
    }
    if (kind === 'reasoning') {
      return {
        ...base,
        type: 'reasoning',
        summary: Array.isArray(raw.summary) ? raw.summary : [],
        content: asString(raw.text) !== undefined ? [raw.text] : (Array.isArray(raw.content) ? raw.content : []),
      }
    }
    if (kind === 'toolCall' || kind === 'userShell') {
      return {
        ...base,
        type: 'commandExecution',
        command: asString(raw.commandText) ?? asString(raw.displayText) ?? asString(raw.tool) ?? kind,
        cwd: asString(raw.cwd) ?? this.state.settings.workspace,
        aggregatedOutput: asString(raw.visibleOutput) ?? asString(raw.text) ?? '',
        exitCode: asNumber(raw.exitCode) ?? null,
      }
    }
    return {
      ...base,
      type: 'museEvent',
      kind,
      text: asString(raw.text) ?? asString(raw.visibleOutput) ?? asString(raw.finalSummary) ?? asString(raw.message) ?? '',
      tool: asString(raw.tool),
    }
  }

  private applyMuseItem(turnId: string, raw: Record<string, any>): void {
    const itemId = asString(raw.itemId) ?? `item-${this.itemCounter++}`
    this.rawItems.set(itemId, raw)
    const view = this.museItemToView(raw, itemId, turnId)
    const turn = this.ensureTurn(turnId)
    const index = turn.items.findIndex(entry => entry.id === itemId)
    if (index >= 0) {
      const existing = turn.items[index]!
      if (mapStatus(raw.status) === 'inProgress') {
        // Deltas are not revisions: keep the longer accumulated text until the
        // authoritative completed item arrives.
        if (view.type === 'agentMessage' && typeof existing.text === 'string' && existing.text.length > String(view.text ?? '').length) view.text = existing.text
        if (view.type === 'reasoning') {
          const existingSummary = Array.isArray(existing.summary) ? existing.summary : []
          const newSummary = Array.isArray(view.summary) ? view.summary : []
          view.summary = newSummary.map((entry: unknown, i: number) => {
            const previous = existingSummary[i]
            return typeof previous === 'string' && typeof entry === 'string' && previous.length > entry.length ? previous : entry
          })
        }
        if (view.type === 'commandExecution' && typeof existing.aggregatedOutput === 'string' && existing.aggregatedOutput.length > String(view.aggregatedOutput ?? '').length) {
          view.aggregatedOutput = existing.aggregatedOutput
        }
      }
      turn.items[index] = view
    } else {
      turn.items.push(view)
    }
    this.touch(mapStatus(raw.status) !== 'inProgress')
  }

  private applyMuseDelta(turnId: string, delta: Record<string, any>): void {
    const itemId = asString(delta.itemId)
    if (itemId === undefined) return
    const text = asString(delta.delta)
    if (text === undefined) return
    const field = asString(delta.field)
    const turn = this.ensureTurn(turnId)
    let view = turn.items.find(entry => entry.id === itemId)
    if (view === undefined) {
      const raw = this.rawItems.get(itemId)
      view = raw === undefined
        ? { id: itemId, type: 'agentMessage', text: '', phase: 'final_answer', status: 'inProgress' }
        : this.museItemToView(raw, itemId, turnId)
      turn.items.push(view)
    }
    if (view.status !== 'inProgress') return
    if (view.type === 'agentMessage') {
      view.text = `${asString(view.text) ?? ''}${text}`
    } else if (view.type === 'reasoning') {
      if (field !== undefined && !/summary/i.test(field)) {
        const content = Array.isArray(view.content) ? [...view.content] : []
        content[0] = `${asString(content[0]) ?? ''}${text}`
        view.content = content
      } else {
        const summary = Array.isArray(view.summary) ? [...view.summary] : []
        summary[0] = `${asString(summary[0]) ?? ''}${text}`
        view.summary = summary
      }
    } else if (view.type === 'commandExecution') {
      view.aggregatedOutput = `${asString(view.aggregatedOutput) ?? ''}${text}`
    } else {
      view.text = `${asString(view.text) ?? ''}${text}`
    }
    this.touch()
  }

  private handleApprovalRequest(requestValue: Record<string, unknown>): Promise<{ choiceId: string }> {
    const request = asRecord(requestValue) ?? {}
    const approvalId = asString(request.approvalId) ?? `approval-${this.itemCounter++}`
    const choicesRaw = Array.isArray(request.availableChoices) ? request.availableChoices : []
    const choiceIds = new Map<string, string>()
    const choices: MuseChatApprovalView['choices'] = []
    for (const entry of choicesRaw) {
      const record = asRecord(entry)
      if (record === undefined) continue
      const choiceId = asString(record.choiceId)
      if (choiceId === undefined) continue
      const id = String(choices.length)
      choiceIds.set(id, choiceId)
      choices.push({ id, label: asString(record.label) ?? choiceId, decision: record.decision ?? choiceId })
    }
    const raw = this.rawItems.get(asString(request.itemId) ?? '') ?? {}
    const command = asString(raw.commandText) ?? asString(raw.displayText)
      ?? asString(request.rawArgs) ?? asString(raw.args)
    const toolName = asString(request.toolName) ?? asString(raw.tool) ?? 'tool'
    const view: MuseChatApprovalView = {
      id: approvalId,
      method: 'muse/approval',
      kind: request.protectedWrite === true ? 'fileChange' : 'command',
      threadId: asString(request.sessionId) ?? this.state.activeThreadId ?? '',
      turnId: asString(request.turnId) ?? '',
      itemId: asString(request.itemId) ?? '',
      title: request.protectedWrite === true ? 'Muse 请求修改受保护文件' : `Muse 请求执行工具：${toolName}`,
      ...(command === undefined ? {} : { command: capText(command, 4_000) }),
      ...(this.state.settings.workspace.length > 0 ? { cwd: this.state.settings.workspace } : {}),
      ...(asString(request.reviewerReason) === undefined ? {} : { reason: asString(request.reviewerReason)! }),
      choices,
      createdAt: this.now(),
    }
    return new Promise((resolve) => {
      this.pendingApprovals.set(approvalId, { view, choiceIds, resolve })
      this.touch(true)
    })
  }

  private settlePendingApprovals(): void {
    for (const [id, pending] of this.pendingApprovals) {
      this.pendingApprovals.delete(id)
      const denied = pending.view.choices.find(choice => /denied|abort|timedOut/i.test(String(choice.decision))) ?? pending.view.choices[pending.view.choices.length - 1]
      const original = denied === undefined ? undefined : pending.choiceIds.get(denied.id)
      if (original !== undefined) pending.resolve({ choiceId: original })
    }
  }

  private handleClientClosed(): void {
    if (this.disposed) return
    this.state.ready = false
    this.state.phase = 'error'
    this.state.error = 'Muse 服务已断开'
    this.state.busy = false
    this.activeTurnId = undefined
    this.activeTurn = undefined
    this.session = undefined
    this.client = undefined
    this.settlePendingApprovals()
    this.pushWarning('Muse 服务已断开，点击刷新或重试重新连接')
    this.touch(true)
  }

  private scheduleAfterTurn(): void {
    if (this.refreshTimer !== undefined) clearTimeout(this.refreshTimer)
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = undefined
      void Promise.allSettled([this.refreshUsageInternal(), this.loadThreadsInternal()])
        .then(() => this.touch(false))
    }, 50)
    this.refreshTimer.unref?.()
  }

  private clearActiveThread(): void {
    if (this.state.activeThreadId !== null) this.suppressedSessions.add(this.state.activeThreadId)
    this.state.activeThreadId = null
    this.state.thread = null
    this.state.turns = []
    this.state.tokenUsage = null
    this.state.busy = false
    this.state.error = null
    this.activeTurnId = undefined
    this.activeTurn = undefined
    this.session = undefined
    this.settlePendingApprovals()
    this.rawItems.clear()
    if (this.state.ready) this.persist()
  }

  // ── turn/item helpers ─────────────────────────────────────────────────────

  private upsertTurn(turn: MuseChatTurnView): void {
    const index = this.state.turns.findIndex(entry => entry.id === turn.id)
    if (index >= 0) this.state.turns[index] = { ...this.state.turns[index]!, ...turn }
    else this.state.turns.push(turn)
  }

  private ensureTurn(turnId: string): MuseChatTurnView {
    let turn = this.state.turns.find(entry => entry.id === turnId)
    if (turn === undefined) {
      turn = { id: turnId, status: 'inProgress', error: null, items: [] }
      this.state.turns.push(turn)
    }
    return turn
  }

  private pushWarning(message: string): void {
    const trimmed = message.trim()
    if (trimmed.length === 0) return
    if (this.state.warnings[this.state.warnings.length - 1] === trimmed) return
    this.state.warnings = [...this.state.warnings.slice(-(MAX_WARNINGS - 1)), trimmed]
    this.touch(false)
  }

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

export { defaultStateFile, describe as describeMuseError }
