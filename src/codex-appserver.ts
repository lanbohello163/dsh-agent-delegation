import { spawn, type ChildProcess } from 'node:child_process'
import { resolveCodexLaunch } from './codex-run.js'

/**
 * Minimal JSON-RPC client for OpenAI Codex's official `codex app-server`
 * (newline-delimited JSON over stdio). Orca Desktop uses the same protocol for
 * its Codex chat surface; it keeps one server process alive and drives many
 * turns in one thread.
 */

export interface CodexNotification {
  method: string
  params?: Record<string, unknown>
}

export interface CodexServerRequest {
  id: number | string
  method: string
  params?: Record<string, unknown>
}

export interface CodexLoggerLike {
  info?: (message: string) => void
  warn?: (message: string) => void
  error?: (message: string) => void
}

export interface CodexAppServerClientOptions {
  /** Explicit codex path/command; omitted resolves `codex` on PATH. */
  command?: string
  logger?: CodexLoggerLike
  env?: NodeJS.ProcessEnv
  onNotification: (notification: CodexNotification) => void
  onServerRequest: (request: CodexServerRequest) => void
  onExit?: (reason: string) => void
  onStderr?: (chunk: string) => void
}

interface PendingRequest {
  method: string
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout> | undefined
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export class CodexAppServerClient {
  private readonly options: CodexAppServerClientOptions
  private child: ChildProcess | undefined
  private nextId = 1
  private readonly pending = new Map<number, PendingRequest>()
  private buffer = ''
  private started = false
  private startPromise: Promise<void> | undefined
  private closing = false
  private exited = false
  private stderrTail = ''

  constructor(options: CodexAppServerClientOptions) {
    this.options = options
  }

  get running(): boolean {
    return this.started && !this.closing && !this.exited
  }

  private log(level: 'info' | 'warn' | 'error', message: string): void {
    this.options.logger?.[level]?.('agent-delegation: ' + message)
  }

  private write(payload: Record<string, unknown>): void {
    const stdin = this.child?.stdin
    if (stdin === undefined || stdin === null || stdin.destroyed || !stdin.writable) {
      throw new Error('Codex app-server 连接已关闭')
    }
    stdin.write(`${JSON.stringify(payload)}\n`)
  }

  /** Spawn the server, perform the initialize handshake, and return when ready. */
  async start(): Promise<void> {
    if (this.started && this.running) return
    if (this.startPromise !== undefined) return this.startPromise
    this.startPromise = this.startInternal().finally(() => {
      this.startPromise = undefined
    })
    return this.startPromise
  }

  private async startInternal(): Promise<void> {
    if (this.closing) throw new Error('Codex app-server 已关闭')
    this.exited = false
    const launch = resolveCodexLaunch(this.options.command)
    if (launch === undefined) {
      throw new Error(
        '找不到 Codex CLI。请确认已安装 OpenAI Codex CLI 并登录（codex login），或在插件设置中填写 codexCommand 完整路径。',
      )
    }
    const args = [...launch.prefixArgs, 'app-server']
    this.log('info', `starting codex app-server (${launch.source})`)
    const child = spawn(
      launch.shell === true ? `"${launch.executable.replace(/"/g, '\\"')}"` : launch.executable,
      launch.shell === true ? args.map(arg => `"${arg.replace(/"/g, '\\"')}"`) : args,
      {
        env: {
          ...process.env,
          ...(this.options.env ?? {}),
          ...(launch.executable === process.execPath ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
        },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        ...(launch.shell === true ? { shell: true } : {}),
      },
    )
    this.child = child
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      this.buffer += chunk
      let index: number
      while ((index = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, index).trim()
        this.buffer = this.buffer.slice(index + 1)
        if (line.length > 0) this.handleLine(line)
      }
    })
    child.stderr?.on('data', (chunk: string) => {
      this.stderrTail = `${this.stderrTail}${chunk}`.slice(-8_000)
      this.options.onStderr?.(chunk)
    })
    child.on('error', (error: Error) => {
      this.handleExit(`Codex app-server 启动失败：${error.message}`)
    })
    child.on('exit', (code, signal) => {
      if (!this.closing) {
        const detail = this.stderrTail.trim().split(/\r?\n/).slice(-6).join(' | ')
        this.handleExit(`Codex app-server 已退出（${String(code)}${signal !== null ? `, ${signal}` : ''}）${detail.length > 0 ? `：${detail}` : ''}`)
      }
    })
    try {
      await this.request('initialize', {
        clientInfo: { name: 'dsh_agent_delegation', title: 'DSH Agent Delegation', version: '0.3.0' },
        capabilities: { experimentalApi: true },
      }, 30_000)
      if (this.closing || this.exited) throw new Error('Codex app-server 在初始化时退出')
      this.notify('initialized', {})
      this.started = true
    } catch (error) {
      this.closing = true
      try { this.child?.kill() } catch { /* already gone */ }
      this.closing = false
      throw error
    }
  }

  private handleExit(reason: string): void {
    if (this.exited) return
    this.exited = true
    this.started = false
    for (const pending of this.pending.values()) {
      if (pending.timer !== undefined) clearTimeout(pending.timer)
      pending.reject(new Error(reason))
    }
    this.pending.clear()
    if (!this.closing) this.options.onExit?.(reason)
  }

  private handleLine(line: string): void {
    let message: unknown
    try {
      message = JSON.parse(line)
    } catch {
      return
    }
    if (typeof message !== 'object' || message === null) return
    const record = message as Record<string, unknown>
    if (typeof record.id === 'number' && (typeof record.result !== 'undefined' || typeof record.error !== 'undefined' || 'method' in record === false)) {
      const pending = this.pending.get(record.id)
      if (pending === undefined) return
      this.pending.delete(record.id)
      if (pending.timer !== undefined) clearTimeout(pending.timer)
      if (record.error !== undefined) {
        const errorRecord = record.error as { message?: unknown; code?: unknown }
        const detail = typeof errorRecord?.message === 'string' ? errorRecord.message : JSON.stringify(record.error)
        pending.reject(new Error(`Codex app-server ${pending.method} 失败：${detail}`))
      } else {
        pending.resolve(record.result)
      }
      return
    }
    if (typeof record.method !== 'string') return
    if (typeof record.id === 'number' || typeof record.id === 'string') {
      this.options.onServerRequest({
        id: record.id,
        method: record.method,
        ...(typeof record.params === 'object' && record.params !== null
          ? { params: record.params as Record<string, unknown> }
          : {}),
      })
      return
    }
    this.options.onNotification({
      method: record.method,
      ...(typeof record.params === 'object' && record.params !== null
        ? { params: record.params as Record<string, unknown> }
        : {}),
    })
  }

  request(method: string, params: Record<string, unknown> = {}, timeoutMs = 30_000): Promise<unknown> {
    if (this.closing) return Promise.reject(new Error('Codex app-server 已关闭'))
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = timeoutMs > 0
        ? setTimeout(() => {
            this.pending.delete(id)
            reject(new Error(`Codex app-server ${method} 超时（${Math.round(timeoutMs / 1000)}s）`))
          }, timeoutMs)
        : undefined
      timer?.unref?.()
      this.pending.set(id, { method, resolve, reject, timer })
      try {
        this.write({ jsonrpc: '2.0', id, method, params })
      } catch (error) {
        this.pending.delete(id)
        if (timer !== undefined) clearTimeout(timer)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  notify(method: string, params: Record<string, unknown> = {}): void {
    if (this.closing) return
    this.write({ jsonrpc: '2.0', method, params })
  }

  respond(id: number | string, result: unknown): void {
    if (this.closing) return
    this.write({ jsonrpc: '2.0', id, result })
  }

  respondError(id: number | string, code: number, message: string): void {
    if (this.closing) return
    this.write({ jsonrpc: '2.0', id, error: { code, message } })
  }

  async close(): Promise<void> {
    if (this.closing) return
    this.closing = true
    const child = this.child
    this.child = undefined
    const pending = [...this.pending.values()]
    this.pending.clear()
    for (const entry of pending) {
      if (entry.timer !== undefined) clearTimeout(entry.timer)
      entry.reject(new Error('Codex app-server 连接已关闭'))
    }
    if (child === undefined || this.exited) return
    await new Promise<void>((resolve) => {
      let settled = false
      const done = (): void => {
        if (settled) return
        settled = true
        resolve()
      }
      child.once('exit', done)
      try { child.stdin?.end() } catch { /* ignore */ }
      const hard = setTimeout(() => {
        try { child.kill() } catch { /* already gone */ }
        done()
      }, 2_000)
      hard.unref?.()
      setTimeout(done, 3_000).unref?.()
    })
  }
}

export { errorMessage }
