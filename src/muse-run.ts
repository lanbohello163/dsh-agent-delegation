import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { DelegationError } from './codex-run.js'
import type { MuseApprovalMode } from './config.js'

/**
 * Meta Muse Code wrapper built on the official `@muse-code/sdk`
 * (Muse Session Protocol). It spawns the user's installed `muse` CLI with
 * `serve`, opens a session in the given workspace, runs one turn with the
 * prompt, and closes the client. No browser automation, token scraping, or
 * private APIs are involved.
 */

export interface MuseSessionLike {
  run(prompt: string, options?: { signal?: AbortSignal }): Promise<{
    finalText?: string
    outcome?: unknown
  }>
}

export interface MuseClientLike {
  startSession(options: { workspaceRoot: string; approvalMode?: MuseApprovalMode }): Promise<MuseSessionLike>
  close(): Promise<void>
}

export type MuseSpawn = (options: Record<string, unknown>) => Promise<MuseClientLike>

export interface MuseRunOptions {
  prompt: string
  cwd: string
  /** Explicit path to the `muse` executable; omitted lets the SDK discover it on PATH. */
  command?: string
  /** Muse session approval mode; omitted uses the Muse host default. */
  approvalMode?: MuseApprovalMode
  timeoutSec?: number
  maxResultChars?: number
  signal?: AbortSignal
  env?: NodeJS.ProcessEnv
  /** Test seam: replace the SDK spawn (defaults to MuseClient.spawn from @muse-code/sdk). */
  spawnMuse?: MuseSpawn
  /** Test seam: replace the muse binary resolver. */
  resolveBinary?: (command?: string) => string | undefined
}

export interface MuseRunResult {
  text: string
  truncated: boolean
  durationMs: number
}

function truncate(text: string, max: number): { text: string; truncated: boolean } {
  if (text.length <= max) return { text, truncated: false }
  return { text: `${text.slice(0, Math.max(0, max - 1))}…`, truncated: true }
}

function describeFailure(value: unknown): string {
  try { return JSON.stringify(value).slice(0, 500) } catch { return String(value) }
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

/** The official Windows installer writes a `muse.cmd` shim plus a versioned native `muse-bin-*.exe`. */
function nativeBinaryFromShim(shimPath: string): string | undefined {
  if (process.platform !== 'win32') return undefined
  const dir = dirname(shimPath)
  try {
    const version = readFileSync(join(dir, '.muse-version'), 'utf8').trim()
    if (/^[0-9A-Za-z._-]+$/.test(version)) {
      const exact = join(dir, `muse-bin-${version}.exe`)
      if (existsSync(exact)) return exact
    }
  } catch { /* fall through to directory scan */ }
  try {
    const candidates = readdirSync(dir)
      .filter(name => /^muse-bin-.*\.exe$/i.test(name))
      .sort()
    const latest = candidates[candidates.length - 1]
    if (latest !== undefined) return join(dir, latest)
  } catch { /* not a readable directory */ }
  return undefined
}

function isShim(fileName: string): boolean {
  return /\.(?:cmd|bat|ps1)$/i.test(fileName)
}

/**
 * Resolve the real Muse executable. The official Windows installer exposes
 * only a `muse.cmd` shim (its directory is on PATH), while `MuseClient.spawn`
 * looks for `muse.exe` and spawns it without a shell. Resolve the native
 * versioned binary beside the shim so `museCommand` can stay empty.
 */
export function resolveMuseBinary(command?: string): string | undefined {
  const configured = (command ?? '').trim()
  const fromCandidate = (candidate: string, allowMissingPath: boolean): string | undefined => {
    if (isShim(basename(candidate))) {
      // A .cmd/.ps1 shim cannot be spawned without a shell; only the native
      // binary beside it is usable by the SDK. If none exists, report not found.
      return nativeBinaryFromShim(candidate)
    }
    if (existsSync(candidate) || allowMissingPath) return candidate
    return undefined
  }
  if (configured.length > 0) {
    if (configured.includes('/') || configured.includes('\\') || existsSync(configured)) {
      // An explicit path that does not exist is returned as-is so the SDK surfaces its own error.
      return fromCandidate(configured, true)
    }
    const found = whereCandidates(configured)
    if (found.length > 0) {
      for (const candidate of found) {
        const resolved = fromCandidate(candidate, false)
        if (resolved !== undefined) return resolved
      }
      return found[0]
    }
    return configured
  }
  for (const name of ['muse.exe', 'muse.cmd', 'muse.bat', 'muse']) {
    for (const candidate of whereCandidates(name)) {
      const resolved = fromCandidate(candidate, false)
      if (resolved !== undefined) return resolved
    }
  }
  const installDirs = [
    process.env.LOCALAPPDATA !== undefined ? join(process.env.LOCALAPPDATA, 'Programs', 'muse') : undefined,
    join(homedir(), '.local', 'bin'),
  ]
  for (const dir of installDirs) {
    if (dir === undefined) continue
    for (const shimName of ['muse.cmd', 'muse.exe', 'muse']) {
      const candidate = join(dir, shimName)
      if (!existsSync(candidate)) continue
      const resolved = fromCandidate(candidate, false)
      if (resolved !== undefined) return resolved
    }
  }
  return undefined
}

export async function runMuse(options: MuseRunOptions): Promise<MuseRunResult> {
  if (options.signal?.aborted === true) throw new DelegationError('Muse 调用在启动前已被取消。')
  const started = Date.now()
  let spawnMuse = options.spawnMuse
  if (spawnMuse === undefined) {
    try {
      const sdk = await import('@muse-code/sdk')
      spawnMuse = (sdkOptions: Record<string, unknown>) =>
        sdk.MuseClient.spawn(sdkOptions as unknown as Parameters<typeof sdk.MuseClient.spawn>[0]) as unknown as Promise<MuseClientLike>
    } catch (error) {
      throw new DelegationError(`无法加载 @muse-code/sdk：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const signals: AbortSignal[] = []
  if (options.signal !== undefined) signals.push(options.signal)
  const timeoutMs = options.timeoutSec === undefined || options.timeoutSec <= 0 ? 0 : options.timeoutSec * 1_000
  if (timeoutMs > 0) signals.push(AbortSignal.timeout(timeoutMs))
  const signal = signals.length === 0 ? undefined : signals.length === 1 ? signals[0]! : AbortSignal.any(signals)

  let stderr = ''
  let client: MuseClientLike | undefined
  const resolvedBinary = (options.resolveBinary ?? resolveMuseBinary)(options.command)
  try {
    client = await spawnMuse({
      ...(resolvedBinary !== undefined ? { museBin: resolvedBinary } : {}),
      args: ['serve'],
      cwd: options.cwd,
      env: { ...process.env, ...(options.env ?? {}) },
      clientInfo: { name: 'dsh_agent_delegation', version: '0.1.0' },
      ...(signal === undefined ? {} : { signal }),
      onStderr: (chunk: string) => { stderr = `${stderr}${chunk}`.slice(-4_000) },
    })
    const session = await client.startSession({
      workspaceRoot: options.cwd,
      ...(options.approvalMode === undefined ? {} : { approvalMode: options.approvalMode }),
    })
    const result = await session.run(options.prompt, signal === undefined ? {} : { signal })
    const outcome = result.outcome as {
      kind?: string
      params?: { terminal?: unknown; error?: { message?: unknown } }
    } | undefined
    const params = outcome?.kind === 'completed' ? outcome.params : undefined
    if (params?.terminal === 'failed') {
      const detail = typeof params.error?.message === 'string' ? params.error.message : describeFailure(outcome)
      const loginHint = /not logged in|authRequired|run \/login|no credential/i.test(detail)
        ? ' 请先在本机终端运行 `muse login` 完成 Meta 账号登录（浏览器里确认一次），登录后再试。'
        : ''
      throw new DelegationError(`Muse 回合失败：${detail}${loginHint}`)
    }
    const text = result.finalText
    if (text === undefined || text.trim().length === 0) {
      throw new DelegationError(
        `Muse 回合结束但没有返回最终回答（${describeFailure(outcome)}）。${stderr.trim().length > 0 ? ` stderr: ${stderr.trim().slice(-800)}` : ''}`,
      )
    }
    const limited = truncate(text, options.maxResultChars ?? 12_000)
    return { text: limited.text, truncated: limited.truncated, durationMs: Date.now() - started }
  } catch (error) {
    if (error instanceof DelegationError) throw error
    const aborted = signal?.aborted === true
    if (aborted) {
      const reason = signal.reason
      const message = reason instanceof Error ? reason.message : String(reason)
      throw new DelegationError(`Muse 调用已取消或超时：${message}`)
    }
    const detail = error instanceof Error ? error.message : String(error)
    const hint = /muse.*(?:not found|ENOENT|discovery)|MuseHostDiscoveryError|no muse host found/i.test(detail)
      ? '找不到 Muse CLI。请确认已安装 Meta Muse Code CLI 并登录（muse），或在插件设置中填写 museCommand 完整路径。'
      : ''
    throw new DelegationError(`${hint}${detail}${stderr.trim().length > 0 ? ` | stderr: ${stderr.trim().slice(-800)}` : ''}`)
  } finally {
    if (client !== undefined) {
      try { await client.close() } catch { /* best effort during teardown */ }
    }
  }
}
