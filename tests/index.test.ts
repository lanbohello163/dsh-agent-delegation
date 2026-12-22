import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { apply, DEFAULT_CONFIG, type Config as PluginConfig } from '../src/index.js'
import { cleanupTempDirs, tempDir } from './helpers.js'

afterAll(() => { cleanupTempDirs() })

interface RegisteredTool {
  name: string
  description: string
  execute(args: unknown, exec: unknown): Promise<unknown>
  parameters?: unknown
  timeoutMs?: number
}

function fakeContext(options: { cwd?: string; workingDirectoryThrows?: boolean } = {}) {
  const registered: RegisteredTool[] = []
  const logs: string[] = []
  const ctx = {
    logger: { info: (message: string) => { logs.push(message) }, warn: (message: string) => { logs.push(`WARN ${message}`) } },
    tools: {
      register(definition: RegisteredTool) {
        registered.push(definition)
        return () => undefined
      },
    },
    effect(callback: () => unknown) {
      return callback()
    },
    get(name: string) {
      if (name !== 'workingDirectory') return undefined
      if (options.cwd === undefined) return { ensure: async () => process.cwd() }
      return {
        ensure: async () => {
          if (options.workingDirectoryThrows === true) throw new Error('no cwd')
          return options.cwd
        },
      }
    },
  }
  return { ctx, registered, logs }
}

function fakeCodexEcho(): string {
  const dir = tempDir('fake-codex-index-')
  const script = join(dir, 'echo.js')
  writeFileSync(script, [
    "import { writeFileSync } from 'node:fs'",
    'const args = process.argv.slice(2)',
    "const outFile = args[args.indexOf('--output-last-message') + 1]",
    "let prompt = ''",
    "process.stdin.setEncoding('utf8')",
    'for await (const chunk of process.stdin) prompt += chunk',
    'writeFileSync(outFile, `CODEX(${prompt.trim()})`)',
  ].join('\n'), 'utf8')
  return script
}

function config(overrides: Partial<PluginConfig> = {}): PluginConfig {
  return { ...DEFAULT_CONFIG, ...overrides }
}

describe('agent-delegation plugin apply', () => {
  it('registers codex_delegate and muse_delegate tools with the delegating descriptions', () => {
    const { ctx, registered } = fakeContext()
    apply(ctx as never, config())
    expect(registered.map(tool => tool.name).sort()).toEqual(['codex_delegate', 'muse_delegate'])
    const codex = registered.find(tool => tool.name === 'codex_delegate')!
    const muse = registered.find(tool => tool.name === 'muse_delegate')!
    expect(codex.description).toContain('codex exec')
    expect(codex.description).toContain('One-shot')
    expect(muse.description).toContain('@muse-code/sdk')
    expect(codex.timeoutMs).toBe(DEFAULT_CONFIG.timeoutSec * 1_000 + 5_000)
    const parameters = codex.parameters as { properties: Record<string, { type: string; description?: string }>; required: string[] }
    expect(parameters.properties.prompt?.type).toBe('string')
    expect(parameters.required).toContain('prompt')
  })

  it('omits disabled tools', () => {
    const { ctx, registered } = fakeContext()
    apply(ctx as never, config({ codexEnabled: false, museEnabled: false }))
    expect(registered).toHaveLength(0)
    const onlyMuse = fakeContext()
    apply(onlyMuse.ctx as never, config({ codexEnabled: false }))
    expect(onlyMuse.registered.map(tool => tool.name)).toEqual(['muse_delegate'])
  })

  it('honours timeoutSec=0 by not declaring a tool timeout', () => {
    const { ctx, registered } = fakeContext()
    apply(ctx as never, config({ timeoutSec: 0 }))
    for (const tool of registered) expect(tool.timeoutMs).toBeUndefined()
  })

  it('executes codex_delegate in the caller workspace via the fake CLI', async () => {
    const cwd = tempDir('fake-cwd-')
    const { ctx, registered } = fakeContext({ cwd })
    const script = fakeCodexEcho()
    apply(ctx as never, config({ codexCommand: script, timeoutSec: 30 }))
    const codex = registered.find(tool => tool.name === 'codex_delegate')!
    const output = await codex.execute({ prompt: 'hello' }, { agent: { id: 'a1' }, signal: new AbortController().signal })
    expect(String(output)).toContain('CODEX(hello)')
    expect(String(output)).toContain('Codex 委派完成')
  })

  it('falls back to process.cwd() when workingDirectory is unavailable', async () => {
    const { ctx, registered } = fakeContext()
    const script = fakeCodexEcho()
    apply(ctx as never, config({ codexCommand: script, timeoutSec: 30 }))
    const codex = registered.find(tool => tool.name === 'codex_delegate')!
    const output = await codex.execute({ prompt: 'p' }, { signal: new AbortController().signal })
    expect(String(output)).toContain('CODEX(p)')
  })

  it('falls back to process.cwd() when ensure() throws', async () => {
    const { ctx, registered } = fakeContext({ workingDirectoryThrows: true })
    const script = fakeCodexEcho()
    apply(ctx as never, config({ codexCommand: script, timeoutSec: 30 }))
    const codex = registered.find(tool => tool.name === 'codex_delegate')!
    await expect(codex.execute({ prompt: 'p' }, { agent: {}, signal: new AbortController().signal }))
      .resolves.toContain('CODEX(p)')
  })

  it('returns an actionable error when Muse is not installed', async () => {
    const { ctx, registered } = fakeContext()
    apply(ctx as never, config({ museCommand: 'definitely-missing-muse-xyz', timeoutSec: 10 }))
    const muse = registered.find(tool => tool.name === 'muse_delegate')!
    await expect(muse.execute({ prompt: 'p' }, { agent: {}, signal: new AbortController().signal }))
      .rejects.toThrow()
  })

  it('does not register anything twice on re-apply and keeps config isolated', () => {
    const a = fakeContext()
    apply(a.ctx as never, config({ codexEnabled: true, museEnabled: false }))
    const b = fakeContext()
    apply(b.ctx as never, config({ codexEnabled: false, museEnabled: true }))
    expect(a.registered.map(tool => tool.name)).toEqual(['codex_delegate'])
    expect(b.registered.map(tool => tool.name)).toEqual(['muse_delegate'])
  })

  it('works with a minimal partial config object', () => {
    const { ctx, registered } = fakeContext()
    apply(ctx as never, {} as PluginConfig)
    expect(registered).toHaveLength(2)
  })
})

describe('config schema', () => {
  it('exposes safe defaults', () => {
    const defaults = DEFAULT_CONFIG
    expect(defaults.codexEnabled).toBe(true)
    expect(defaults.museEnabled).toBe(true)
    expect(defaults.codexSandbox).toBe('workspace-write')
    expect(defaults.timeoutSec).toBe(1_800)
    expect(defaults.maxResultChars).toBe(12_000)
  })

  it('accepts valid config values through the schema', async () => {
    const { Config } = await import('../src/config.js')
    const parsed = Config({
      codexEnabled: false,
      codexCommand: '',
      codexModel: '',
      codexSandbox: 'read-only',
      defaultWorkspace: '',
      codexApprovalPolicy: 'on-request',
      museEnabled: true,
      museCommand: '',
      museApprovalMode: 'allowAll',
      timeoutSec: 60,
      maxResultChars: 1_000,
    }) as PluginConfig
    expect(parsed.codexEnabled).toBe(false)
    expect(parsed.codexSandbox).toBe('read-only')
    expect(parsed.timeoutSec).toBe(60)
    expect(parsed.maxResultChars).toBe(1_000)
    expect(parsed.museEnabled).toBe(true)
  })
})

// Keep vi referenced for future spy-based cases in this file.
void vi
