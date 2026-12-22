import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  buildCodexExecArgs,
  DelegationError,
  launchForCodexCandidate,
  parseCodexJsonl,
  resolveCodexLaunch,
  runCodex,
} from '../src/index.js'
import { cleanupTempDirs, tempDir } from './helpers.js'

afterAll(() => { cleanupTempDirs() })

function fakeCodex(name: string, body: string): string {
  const dir = tempDir('fake-codex-')
  const script = join(dir, `${name}.js`)
  writeFileSync(script, body, 'utf8')
  return script
}

const ECHO_SCRIPT = [
  "import { writeFileSync } from 'node:fs'",
  'const args = process.argv.slice(2)',
  "const outIdx = args.indexOf('--output-last-message')",
  "const outFile = outIdx >= 0 ? args[outIdx + 1] : ''",
  "let prompt = ''",
  "process.stdin.setEncoding('utf8')",
  'for await (const chunk of process.stdin) prompt += chunk',
  "const text = 'FAKE:' + prompt.trim()",
  'if (outFile) writeFileSync(outFile, text)',
  "console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text } }))",
  "console.log(JSON.stringify({ type: 'turn.completed' }))",
].join('\n')

describe('codex-run helpers', () => {
  it('builds codex exec args using stdin for the prompt and explicit sandbox/model/cwd', () => {
    const args = buildCodexExecArgs({
      cwd: 'C:\\work\\proj',
      outputFile: 'C:\\tmp\\last.txt',
      sandbox: 'read-only',
      model: 'gpt-x',
    })
    expect(args).toEqual([
      'exec', '--skip-git-repo-check', '--json', '--color', 'never',
      '--sandbox', 'read-only', '--cd', 'C:\\work\\proj',
      '--output-last-message', 'C:\\tmp\\last.txt',
      '--model', 'gpt-x', '-',
    ])
    expect(args).not.toContain('do the task')
  })

  it('parses codex exec --json agent messages and failures', () => {
    const stdout = [
      JSON.stringify({ type: 'thread.started', thread_id: 't' }),
      JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'first' } }),
      JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'final' } }),
      'not json',
    ].join('\n')
    expect(parseCodexJsonl(stdout)).toEqual({ agentText: 'final' })
    const failed = JSON.stringify({ type: 'turn.failed', error: { message: 'rate limit' } })
    expect(parseCodexJsonl(failed)).toEqual({ errorText: 'rate limit' })
  })

  it('resolves .js candidates through the current Node/Electron executable', () => {
    const launch = launchForCodexCandidate('C:\\tools\\codex.js')
    expect(launch.executable).toBe(process.execPath)
    expect(launch.prefixArgs).toEqual(['C:\\tools\\codex.js'])
  })

  it.runIf(process.platform === 'win32')('resolves the npm codex.cmd shim to node + codex.js', () => {
    const dir = tempDir('fake-codex-cmd-')
    writeFileSync(join(dir, 'codex.cmd'), '@echo off\r\n', 'utf8')
    const scriptDir = join(dir, 'node_modules', '@openai', 'codex', 'bin')
    mkdirSync(scriptDir, { recursive: true })
    writeFileSync(join(scriptDir, 'codex.js'), '// fake', 'utf8')
    const launch = launchForCodexCandidate(join(dir, 'codex.cmd'))
    expect(launch.prefixArgs).toEqual([join(scriptDir, 'codex.js')])
    expect(launch.shell).toBeUndefined()
  })

  it('returns undefined when no Codex CLI can be discovered', () => {
    expect(resolveCodexLaunch('definitely-not-a-real-codex-command-xyz')).toBeUndefined()
  })
})

describe('runCodex', () => {
  it('runs a fake codex CLI, feeds the prompt on stdin, and returns the last message', async () => {
    const script = fakeCodex('echo', ECHO_SCRIPT)
    const dir = tempDir('fake-codex-cwd-')
    const result = await runCodex({ prompt: 'hello codex', cwd: dir, command: script, timeoutSec: 30 })
    expect(result.text).toBe('FAKE:hello codex')
    expect(result.truncated).toBe(false)
    expect(result.exitCode).toBe(0)
    expect(result.durationMs).toBeGreaterThanOrEqual(0)
  })

  it('uses the JSONL agent message when no last-message file is produced', async () => {
    const script = fakeCodex('jsonl-only', [
      'process.stdin.resume()',
      "process.stdin.on('end', () => {",
      "  console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'from-jsonl' } }))",
      '})',
    ].join('\n'))
    const result = await runCodex({ prompt: 'x', cwd: tempDir(), command: script, timeoutSec: 30 })
    expect(result.text).toBe('from-jsonl')
  })

  it('truncates long answers with a marker', async () => {
    const script = fakeCodex('long', ECHO_SCRIPT)
    const result = await runCodex({ prompt: 'x'.repeat(50), cwd: tempDir(), command: script, timeoutSec: 30, maxResultChars: 20 })
    expect(result.truncated).toBe(true)
    expect(result.text.endsWith('…')).toBe(true)
    expect(result.text.length).toBe(20)
  })

  it('surfaces a non-zero exit with stderr detail', async () => {
    const script = fakeCodex('fail', [
      "console.error('codex exploded: not logged in')",
      'process.exit(3)',
    ].join('\n'))
    const promise = runCodex({ prompt: 'x', cwd: tempDir(), command: script, timeoutSec: 30 })
    await expect(promise).rejects.toBeInstanceOf(DelegationError)
    await expect(runCodex({ prompt: 'x', cwd: tempDir(), command: script, timeoutSec: 30 }))
      .rejects.toThrow(/codex exploded: not logged in/)
  })

  it('adds a codex login hint when the CLI reports an unauthenticated state', async () => {
    const script = fakeCodex('not-logged-in', [
      "console.error('not logged in; run codex login')",
      'process.exit(1)',
    ].join('\n'))
    await expect(runCodex({ prompt: 'x', cwd: tempDir(), command: script, timeoutSec: 30 }))
      .rejects.toThrow(/codex login/)
  })

  it('reports a clear error when the CLI is missing', async () => {
    await expect(runCodex({ prompt: 'x', cwd: tempDir(), command: 'definitely-missing-codex-xyz', timeoutSec: 30 }))
      .rejects.toThrow(/找不到 Codex CLI/)
  })

  it('kills the child on timeout', async () => {
    const script = fakeCodex('slow', [
      'process.stdin.resume()',
      'setTimeout(() => {}, 30_000)',
    ].join('\n'))
    const started = Date.now()
    await expect(runCodex({ prompt: 'x', cwd: tempDir(), command: script, timeoutSec: 0.3 }))
      .rejects.toThrow(/超时/)
    expect(Date.now() - started).toBeLessThan(8_000)
  })

  it('cancels the child when its AbortSignal fires', async () => {
    const script = fakeCodex('abort', [
      'process.stdin.resume()',
      'setTimeout(() => {}, 30_000)',
    ].join('\n'))
    const controller = new AbortController()
    const promise = runCodex({ prompt: 'x', cwd: tempDir(), command: script, timeoutSec: 30, signal: controller.signal })
    setTimeout(() => controller.abort(), 100)
    await expect(promise).rejects.toThrow(/已取消/)
  })

  it('rejects before spawning when the signal is already aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(runCodex({ prompt: 'x', cwd: tempDir(), command: 'whatever', signal: controller.signal }))
      .rejects.toThrow(/启动前已被取消/)
  })

  it('reads a fake last-message file directly when present', async () => {
    const script = fakeCodex('file-only', [
      "import { writeFileSync } from 'node:fs'",
      'const args = process.argv.slice(2)',
      "const outFile = args[args.indexOf('--output-last-message') + 1]",
      'writeFileSync(outFile, "only-from-file")',
    ].join('\n'))
    const result = await runCodex({ prompt: 'x', cwd: tempDir(), command: script, timeoutSec: 30 })
    expect(result.text).toBe('only-from-file')
  })
})
