import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

/**
 * Thin, official-CLI-only wrapper around OpenAI Codex's non-interactive mode:
 * `codex exec`. It uses the user's existing Codex login/config and never
 * touches credentials or browser sessions.
 */

export type CodexSandbox = 'read-only' | 'workspace-write' | 'danger-full-access'

export interface CodexRunOptions {
  prompt: string
  cwd: string
  /** Explicit codex script/executable; omitted resolves `codex` on PATH. */
  command?: string
  model?: string
  sandbox?: CodexSandbox
  timeoutSec?: number
  maxResultChars?: number
  signal?: AbortSignal
  env?: NodeJS.ProcessEnv
}

export interface CodexRunResult {
  text: string
  truncated: boolean
  exitCode: number | null
  durationMs: number
}

export class DelegationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DelegationError'
  }
}

export interface CodexLaunch {
  executable: string
  prefixArgs: string[]
  /** Fall back to cmd.exe only for .cmd files that do not expose their node script. */
  shell?: boolean
  source: string
}

function whereCandidates(name: string): string[] {
  try {
    const tool = process.platform === 'win32' ? 'where.exe' : 'which'
    const output = execFileSync(tool, [name], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    })
    return output.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  } catch {
    return []
  }
}

/** Resolve one PATH candidate (or explicit path) to an executable invocation. */
export function launchForCodexCandidate(candidate: string): CodexLaunch {
  const lower = candidate.toLowerCase()
  if (process.platform === 'win32' && !/\.(?:exe|cmd|bat|js|mjs|cjs)$/.test(lower)) {
    throw new DelegationError(
      `codexCommand 指向了无法直接执行的脚本 "${candidate}"；请使用同目录的 codex.cmd / codex.exe，或留空让插件自动发现。`,
    )
  }
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) {
    return { executable: process.execPath, prefixArgs: [candidate], source: candidate }
  }
  if (process.platform === 'win32') {
    if (lower.endsWith('.exe')) return { executable: candidate, prefixArgs: [], source: candidate }
    if (lower.endsWith('.cmd') || lower.endsWith('.bat')) {
      // npm installs codex as a cmd shim beside node_modules/@openai/codex.
      const script = join(dirname(candidate), 'node_modules', '@openai', 'codex', 'bin', 'codex.js')
      if (existsSync(script)) {
        const node = join(dirname(candidate), 'node.exe')
        return {
          executable: existsSync(node) ? node : 'node',
          prefixArgs: [script],
          source: candidate,
        }
      }
      return { executable: candidate, prefixArgs: [], shell: true, source: candidate }
    }
    if (lower.endsWith('.ps1')) {
      // A PowerShell shim is never spawned directly; let the caller know.
      throw new DelegationError('codexCommand 指向了 .ps1 脚本；请改为 codex.cmd / codex.exe，或留空自动发现。')
    }
  }
  return { executable: candidate, prefixArgs: [], source: candidate }
}

/** Resolve the Codex CLI invocation from config or PATH. */
export function resolveCodexLaunch(command?: string): CodexLaunch | undefined {
  const configured = (command ?? '').trim()
  if (configured.length > 0) {
    if (existsSync(configured) || configured.includes('/') || configured.includes('\\')) {
      return launchForCodexCandidate(configured)
    }
    const found = whereCandidates(configured)
    return found.length > 0 ? launchForCodexCandidate(found[0]!) : undefined
  }
  const found = whereCandidates('codex')
  for (const candidate of found) {
    try {
      return launchForCodexCandidate(candidate)
    } catch { /* try the next candidate */ }
  }
  return undefined
}

function quoteForCmd(arg: string): string {
  if (arg.length === 0) return '""'
  if (!/[\s"&|<>^()%]/.test(arg)) return arg
  return `"${arg.replace(/"/g, '\\"')}"`
}

/**
 * Build the argv for `codex exec` (excluding the executable and its prefix
 * arguments). The prompt is sent on stdin (`-`) so it never appears in argv.
 */
export function buildCodexExecArgs(options: {
  cwd: string
  outputFile: string
  sandbox?: CodexSandbox
  model?: string
}): string[] {
  return [
    'exec',
    '--skip-git-repo-check',
    '--json',
    '--color', 'never',
    '--sandbox', options.sandbox ?? 'workspace-write',
    '--cd', options.cwd,
    '--output-last-message', options.outputFile,
    ...(options.model !== undefined && options.model.length > 0 ? ['--model', options.model] : []),
    '-',
  ]
}

interface ParsedCodexStdout {
  agentText?: string
  errorText?: string
}

/** Parse `codex exec --json` JSONL output (best effort). */
export function parseCodexJsonl(stdout: string): ParsedCodexStdout {
  let agentText: string | undefined
  let errorText: string | undefined
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed.startsWith('{')) continue
    let parsed: unknown
    try { parsed = JSON.parse(trimmed) } catch { continue }
    if (typeof parsed !== 'object' || parsed === null) continue
    const record = parsed as Record<string, unknown>
    const type = record.type
    if (type === 'item.completed' || type === 'item.updated') {
      const item = record.item
      if (typeof item === 'object' && item !== null) {
        const itemRecord = item as Record<string, unknown>
        if (itemRecord.type === 'agent_message' && typeof itemRecord.text === 'string') {
          agentText = itemRecord.text
        }
      }
    } else if (type === 'error') {
      const message = record.message ?? record.error
      if (typeof message === 'string') errorText = message
      else if (typeof message === 'object' && message !== null && typeof (message as { message?: unknown }).message === 'string') {
        errorText = (message as { message: string }).message
      }
    } else if (type === 'turn.failed') {
      const error = record.error
      if (typeof error === 'object' && error !== null && typeof (error as { message?: unknown }).message === 'string') {
        errorText = (error as { message: string }).message
      } else if (typeof error === 'string') errorText = error
    }
  }
  return {
    ...(agentText === undefined ? {} : { agentText }),
    ...(errorText === undefined ? {} : { errorText }),
  }
}

function truncate(text: string, max: number): { text: string; truncated: boolean } {
  if (text.length <= max) return { text, truncated: false }
  return { text: `${text.slice(0, Math.max(0, max - 1))}…`, truncated: true }
}

function tail(text: string, max = 1_500): string {
  const trimmed = text.trim()
  return trimmed.length <= max ? trimmed : trimmed.slice(-max)
}

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true
}

function killTree(child: ChildProcess): void {
  if (child.pid === undefined) {
    try { child.kill() } catch { /* already gone */ }
    return
  }
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
    } catch {
      try { child.kill() } catch { /* already gone */ }
    }
    return
  }
  try { child.kill('SIGTERM') } catch { /* already gone */ }
}

export async function runCodex(options: CodexRunOptions): Promise<CodexRunResult> {
  if (isAborted(options.signal)) throw new DelegationError('Codex 调用在启动前已被取消。')
  const launch = resolveCodexLaunch(options.command)
  if (launch === undefined) {
    throw new DelegationError(
      '找不到 Codex CLI。请确认已安装 OpenAI Codex CLI 并登录（codex login），或在插件设置中填写 codexCommand 完整路径。',
    )
  }
  const started = Date.now()
  const tempDir = mkdtempSync(join(tmpdir(), 'dsh-agent-delegation-'))
  const outputFile = join(tempDir, 'last-message.txt')
  const args = [...launch.prefixArgs, ...buildCodexExecArgs({
    cwd: options.cwd,
    outputFile,
    ...(options.sandbox === undefined ? {} : { sandbox: options.sandbox }),
    ...(options.model === undefined ? {} : { model: options.model }),
  })]
  const spawnArgs = launch.shell === true ? args.map(quoteForCmd) : args
  const executable = launch.shell === true ? quoteForCmd(launch.executable) : launch.executable
  let child: ChildProcess | undefined
  let stdout = ''
  let stderr = ''
  let timedOut = false
  let aborted = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const onAbort = (): void => {
    aborted = true
    if (child !== undefined) killTree(child)
  }
  try {
    child = spawn(executable, spawnArgs, {
      cwd: options.cwd,
      env: { ...process.env, ...(options.env ?? {}), ...(launch.executable === process.execPath ? { ELECTRON_RUN_AS_NODE: '1' } : {}) },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      ...(launch.shell === true ? { shell: true } : {}),
    })
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => { if (stdout.length < 4_000_000) stdout += chunk })
    child.stderr?.on('data', (chunk: string) => { if (stderr.length < 200_000) stderr += chunk })
    options.signal?.addEventListener('abort', onAbort, { once: true })
    if (isAborted(options.signal)) onAbort()

    const timeoutMs = options.timeoutSec === undefined || options.timeoutSec <= 0 ? 0 : options.timeoutSec * 1_000
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true
        if (child !== undefined) killTree(child)
      }, timeoutMs)
      timer.unref?.()
    }
    child.stdin?.on('error', () => { /* EPIPE after early exit is reported via exit code/stderr */ })
    child.stdin?.end(options.prompt, 'utf8')

    const exit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
      child!.once('error', reject)
      child!.once('close', (code, signal) => resolve({ code, signal }))
    })
    const durationMs = Date.now() - started
    if (aborted) throw new DelegationError('Codex 调用已取消。')
    if (timedOut) throw new DelegationError(`Codex 调用超时（${options.timeoutSec} 秒）。`)
    if (exit.code !== 0) {
      const raw = `${tail(stderr)} ${tail(stdout)}`
      const loginHint = /not logged in|please log in|codex login|auth(?:entication)? (?:required|failed)|401/i.test(raw)
        ? ' 请先在本机终端运行 `codex login` 完成登录后再试。'
        : ''
      throw new DelegationError(
        `Codex CLI 退出码 ${String(exit.code)}${exit.signal !== null ? ` (${exit.signal})` : ''}：${tail(stderr) || tail(stdout) || '没有输出'}${loginHint}`,
      )
    }
    let fileText: string | undefined
    try {
      if (existsSync(outputFile)) fileText = readFileSync(outputFile, 'utf8')
    } catch { /* fall back to JSONL */ }
    const parsed = parseCodexJsonl(stdout)
    const text = (fileText !== undefined && fileText.trim().length > 0) ? fileText : (parsed.agentText ?? '')
    if (text.trim().length === 0) {
      throw new DelegationError(
        `Codex CLI 已结束但没有返回最终回答。${parsed.errorText !== undefined ? ` ${parsed.errorText}` : ''}${stderr.trim().length > 0 ? ` ${tail(stderr)}` : ''}`,
      )
    }
    const limited = truncate(text, options.maxResultChars ?? 12_000)
    return { text: limited.text, truncated: limited.truncated, exitCode: exit.code, durationMs }
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    options.signal?.removeEventListener('abort', onAbort)
    if (child !== undefined && child.exitCode === null && !child.killed) killTree(child)
    try { rmSync(tempDir, { recursive: true, force: true }) } catch { /* best effort */ }
  }
}
