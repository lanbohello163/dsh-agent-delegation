import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { DelegationError, resolveMuseBinary, runMuse, type MuseClientLike, type MuseSpawn } from '../src/index.js'
import { cleanupTempDirs, tempDir } from './helpers.js'

afterAll(() => { cleanupTempDirs() })

interface FakeMuseState {
  spawnOptions: Record<string, unknown>[]
  startedWith: { workspaceRoot: string }[]
  prompts: string[]
  closeCalls: number
  runOptions: { signal?: AbortSignal }[]
}

function makeFake(overrides: {
  finalText?: string | undefined
  outcome?: unknown
  spawnError?: Error
  runError?: Error
  hangUntilAbort?: boolean
  closeError?: Error
  stderr?: string
} = {}): { spawnMuse: MuseSpawn; state: FakeMuseState } {
  const state: FakeMuseState = { spawnOptions: [], startedWith: [], prompts: [], closeCalls: 0, runOptions: [] }
  const spawnMuse: MuseSpawn = async (options) => {
    state.spawnOptions.push(options)
    if (typeof options.onStderr === 'function' && overrides.stderr !== undefined) {
      ;(options.onStderr as (chunk: string) => void)(overrides.stderr)
    }
    if (overrides.spawnError !== undefined) throw overrides.spawnError
    const client: MuseClientLike = {
      async startSession(options) {
        state.startedWith.push(options)
        return {
          async run(prompt, runOptions) {
            state.prompts.push(prompt)
            state.runOptions.push(runOptions ?? {})
            if (overrides.hangUntilAbort === true) {
              await new Promise<void>((_resolve, reject) => {
                const signal = runOptions?.signal
                if (signal === undefined) { reject(new Error('test expected a signal')); return }
                if (signal.aborted) { reject(signal.reason ?? new Error('aborted')); return }
                signal.addEventListener('abort', () => reject(signal.reason ?? new Error('aborted')), { once: true })
              })
            }
            if (overrides.runError !== undefined) throw overrides.runError
            return {
              ...(overrides.finalText === undefined ? {} : { finalText: overrides.finalText }),
              outcome: overrides.outcome ?? { kind: 'completed', params: { terminal: 'completed' } },
            }
          },
        }
      },
      async close() {
        state.closeCalls++
        if (overrides.closeError !== undefined) throw overrides.closeError
      },
    }
    return client
  }
  return { spawnMuse, state }
}

describe('runMuse', () => {
  it('spawns Muse through the SDK, starts a workspace session, runs one prompt and closes', async () => {
    const { spawnMuse, state } = makeFake({ finalText: 'MUSE-OK' })
    const result = await runMuse({
      prompt: 'do the task',
      cwd: 'C:\\work\\proj',
      command: 'C:\\Program Files\\muse\\muse.exe',
      timeoutSec: 60,
      approvalMode: 'allowAll',
      spawnMuse,
    })
    expect(result.text).toBe('MUSE-OK')
    expect(result.truncated).toBe(false)
    expect(state.spawnOptions[0]).toMatchObject({
      museBin: 'C:\\Program Files\\muse\\muse.exe',
      args: ['serve'],
      cwd: 'C:\\work\\proj',
    })
    expect((state.spawnOptions[0]!.clientInfo as { name: string }).name).toMatch(/^[a-z0-9_]+$/)
    expect(state.startedWith).toEqual([{ workspaceRoot: 'C:\\work\\proj', approvalMode: 'allowAll' }])
    expect(state.prompts).toEqual(['do the task'])
    expect(state.runOptions[0]!.signal).toBeInstanceOf(AbortSignal)
    expect(state.closeCalls).toBe(1)
  })

  it('omits museBin so the SDK discovers muse on PATH', async () => {
    const { spawnMuse, state } = makeFake({ finalText: 'ok' })
    await runMuse({ prompt: 'p', cwd: 'C:\\w', spawnMuse, resolveBinary: () => undefined })
    expect(state.spawnOptions[0]).not.toHaveProperty('museBin')
  })

  it('drops an undefined finalText and explains the failure', async () => {
    const { spawnMuse, state } = makeFake({ finalText: undefined, outcome: { kind: 'completed', params: { terminal: 'failed', error: { message: 'authRequired: no credential' } } }, stderr: 'diag text' })
    await expect(runMuse({ prompt: 'p', cwd: 'C:\\w', spawnMuse }))
      .rejects.toThrow(/Muse 回合失败：authRequired: no credential/)
    await expect(runMuse({ prompt: 'p', cwd: 'C:\\w', spawnMuse }))
      .rejects.toThrow(/muse login/)
    expect(state.closeCalls).toBe(2)
  })

  it('reports a completed turn with no answer text', async () => {
    const { spawnMuse } = makeFake({ finalText: '   ' })
    await expect(runMuse({ prompt: 'p', cwd: 'C:\\w', spawnMuse }))
      .rejects.toThrow(/没有返回最终回答/)
  })

  it('maps a host discovery failure to an actionable install hint', async () => {
    const { spawnMuse } = makeFake({ spawnError: new Error('no muse host found: pass museBin=<path to a muse binary> or put `muse` on PATH.') })
    await expect(runMuse({ prompt: 'p', cwd: 'C:\\w', spawnMuse }))
      .rejects.toThrow(/找不到 Muse CLI/)
  })

  it('truncates long Muse answers', async () => {
    const { spawnMuse } = makeFake({ finalText: 'z'.repeat(100) })
    const result = await runMuse({ prompt: 'p', cwd: 'C:\\w', spawnMuse, maxResultChars: 10 })
    expect(result.truncated).toBe(true)
    expect(result.text.length).toBe(10)
  })

  it('cancels a running turn through the abort signal and still closes the client', async () => {
    const { spawnMuse, state } = makeFake({ hangUntilAbort: true })
    const controller = new AbortController()
    const promise = runMuse({ prompt: 'p', cwd: 'C:\\w', spawnMuse, signal: controller.signal })
    setTimeout(() => controller.abort(new Error('user cancelled')), 50)
    await expect(promise).rejects.toThrow(/已取消或超时/)
    expect(state.closeCalls).toBe(1)
  })

  it('applies the cooperative timeout and closes the client', async () => {
    const { spawnMuse, state } = makeFake({ hangUntilAbort: true })
    await expect(runMuse({ prompt: 'p', cwd: 'C:\\w', spawnMuse, timeoutSec: 0.15 }))
      .rejects.toThrow(/已取消或超时/)
    expect(state.closeCalls).toBe(1)
  })

  it('swallows close() failures after returning the answer', async () => {
    const { spawnMuse } = makeFake({ finalText: 'done', closeError: new Error('close failed') })
    await expect(runMuse({ prompt: 'p', cwd: 'C:\\w', spawnMuse })).resolves.toMatchObject({ text: 'done' })
  })

  it('rejects before spawning when already aborted', async () => {
    const { spawnMuse, state } = makeFake({ finalText: 'never' })
    const controller = new AbortController()
    controller.abort()
    await expect(runMuse({ prompt: 'p', cwd: 'C:\\w', spawnMuse, signal: controller.signal }))
      .rejects.toBeInstanceOf(DelegationError)
    expect(state.spawnOptions).toHaveLength(0)
  })
})

describe('resolveMuseBinary', () => {
  it.runIf(process.platform === 'win32')('maps the official Windows muse.cmd shim to its versioned native binary', () => {
    const dir = tempDir('fake-muse-shim-')
    writeFileSync(join(dir, '.muse-version'), '1.5.1-R11278.1\n', 'utf8')
    const native = join(dir, 'muse-bin-1.5.1-R11278.1.exe')
    writeFileSync(native, 'fake', 'utf8')
    writeFileSync(join(dir, 'muse.cmd'), '@echo off\r\n', 'utf8')
    expect(resolveMuseBinary(join(dir, 'muse.cmd'))).toBe(native)
  })

  it.runIf(process.platform === 'win32')('falls back to the newest muse-bin-*.exe when .muse-version is missing', () => {
    const dir = tempDir('fake-muse-scan-')
    const older = join(dir, 'muse-bin-1.4.0-R1.exe')
    const newer = join(dir, 'muse-bin-1.5.0-R2.exe')
    writeFileSync(older, 'a', 'utf8')
    writeFileSync(newer, 'b', 'utf8')
    writeFileSync(join(dir, 'muse.cmd'), '@echo off\r\n', 'utf8')
    expect(resolveMuseBinary(join(dir, 'muse.cmd'))).toBe(newer)
  })

  it('passes a direct muse.exe path through', () => {
    const dir = tempDir('fake-muse-exe-')
    const exe = join(dir, 'muse.exe')
    writeFileSync(exe, 'fake', 'utf8')
    expect(resolveMuseBinary(exe)).toBe(exe)
  })

  it('echoes an explicit non-existent path so the SDK reports the real spawn error', () => {
    expect(resolveMuseBinary('C:\\nowhere\\muse.exe')).toBe('C:\\nowhere\\muse.exe')
  })

  it('does not hand a bare .cmd shim (without a native binary) to the SDK', () => {
    const dir = tempDir('fake-muse-shim-only-')
    writeFileSync(join(dir, 'muse.cmd'), '@echo off\r\n', 'utf8')
    expect(resolveMuseBinary(join(dir, 'muse.cmd'))).toBeUndefined()
  })
})
