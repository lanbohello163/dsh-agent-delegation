import { describe, expect, it } from 'vitest'
import { resolveDshWorkspace } from '../src/chat-providers.js'

describe('resolveDshWorkspace', () => {
  it('uses workingDirectory.get() when it returns a directory', () => {
    const ctx = {
      get: (name: string) => name === 'workingDirectory' ? { get: () => 'C:\\legacy-cwd' } : undefined,
    }
    expect(resolveDshWorkspace(ctx)).toBe('C:\\legacy-cwd')
  })

  it('prefers a registered workspace over workingDirectory.defaultDirectory (DSH 0.4)', () => {
    const ctx = {
      get: (name: string) => name === 'workingDirectory'
        ? { defaultDirectory: 'C:\\profiles\\desktop', get: () => { throw new Error('get needs a session') } }
        : {
            list: () => [{ defaultEnvironmentId: 'env-1' }],
            environments: { mainDirectory: () => 'C:\\env-first' },
          },
    }
    expect(resolveDshWorkspace(ctx)).toBe('C:\\env-first')
  })

  it('resolves DSH 0.4 workspace directories through the default environment', () => {
    const ctx = {
      get: (name: string) => name === 'workspaceRegistry'
        ? {
            list: () => [
              { defaultEnvironmentId: 'env-1' },
              { defaultEnvironmentId: 'env-2' },
            ],
            environments: {
              mainDirectory: (id: string) => id === 'env-1' ? 'C:\\first' : 'C:\\second',
            },
          }
        : undefined,
    }
    expect(resolveDshWorkspace(ctx)).toBe('C:\\first')
  })

  it('skips workspaces whose environment cannot be resolved', () => {
    const ctx = {
      get: (name: string) => name === 'workspaceRegistry'
        ? {
            list: () => [{ defaultEnvironmentId: 'env-missing' }, { defaultEnvironmentId: 'env-2' }],
            environments: {
              mainDirectory: (id: string) => {
                if (id === 'env-missing') throw new Error('unknown environment')
                return 'C:\\second'
              },
            },
          }
        : undefined,
    }
    expect(resolveDshWorkspace(ctx)).toBe('C:\\second')
  })

  it('falls back to workingDirectory.defaultDirectory when no workspace resolves', () => {
    const ctx = {
      get: (name: string) => name === 'workingDirectory'
        ? { defaultDirectory: 'C:\\dsh-default', get: () => { throw new TypeError('no session') } }
        : { list: () => [] },
    }
    expect(resolveDshWorkspace(ctx)).toBe('C:\\dsh-default')
  })

  it('tolerates a workingDirectory service whose get() throws without a session', () => {
    const ctx = {
      get: (name: string) => name === 'workingDirectory'
        ? { get: () => { throw new TypeError('cannot read properties of undefined') } }
        : {
            list: () => [{ defaultEnvironmentId: 'env-1' }],
            environments: { mainDirectory: () => 'C:\\env-first' },
          },
    }
    expect(resolveDshWorkspace(ctx)).toBe('C:\\env-first')
  })

  it('keeps the DSH 0.3 workspace.path shape working', () => {
    const ctx = {
      get: (name: string) => name === 'workspaceRegistry'
        ? { list: () => [{ path: 'C:\\legacy-one' }, { path: 'C:\\legacy-two' }] }
        : undefined,
    }
    expect(resolveDshWorkspace(ctx)).toBe('C:\\legacy-one')
  })

  it('returns undefined when nothing is available (caller falls back to process.cwd)', () => {
    expect(resolveDshWorkspace({ get: () => undefined })).toBeUndefined()
    expect(resolveDshWorkspace({})).toBeUndefined()
  })
})
