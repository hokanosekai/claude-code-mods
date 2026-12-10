import { describe, expect, test } from 'claude-code/testing'

import { loadModel, loadRepo, loadUsage, readUsage, refresh, refreshRepo } from '../hooks/sources'

const COPY = { vcs: 'git', root: '/home/user/dotfiles', mainRoot: '/home/user/dotfiles', revision: 'abc1234def5678', branch: 'main', defaultBranch: 'main', remote: null }
const FILE = { path: 'a.ts', renamedFrom: null, added: 1, removed: 0, isBinary: false, isUntracked: false }

type Fake = {
  cwd?: () => Promise<string>
  model?: () => Promise<string>
  usage?: () => Promise<unknown>
  detect?: (a: unknown) => Promise<unknown>
  diff?: (a: unknown) => Promise<unknown>
}

function fake(o: Fake = {}): any {
  return {
    session: {
      cwd: o.cwd ?? (async () => '/home/user/dotfiles'),
      model: o.model ?? (async () => 'claude-opus-5-5'),
      usage: o.usage ?? (async () => ({ startedAt: 0, context: { window: 200_000, percent: 14 }, rateLimits: [{ kind: 'five_hour', percentUsed: 10 }], cost: { usd: 0.3 } })),
    },
    vcs: {
      detect: o.detect ?? (async () => COPY),
      diff: o.diff ?? (async () => ({ base: 'head', files: [] })),
    },
  }
}

const boom = async () => {
  throw new Error('boom')
}

describe('sources', () => {
  test('repo: name from the root, branch, clean', async () => {
    expect(await loadRepo(fake())).toEqual({ name: 'dotfiles', branch: 'main', dirty: false })
  })

  test('repo: asks vcs.detect for the session folder and vcs.diff for the root, stat only', async () => {
    const seen: unknown[] = []
    await loadRepo(fake({ detect: async a => (seen.push(a), COPY), diff: async a => (seen.push(a), { base: 'head', files: [] }) }))
    expect(seen).toEqual([
      { path: '/home/user/dotfiles' },
      { path: '/home/user/dotfiles', vcs: 'git', base: 'head', isStatOnly: true },
    ])
  })

  test('repo: any changed file means dirty', async () => {
    expect((await loadRepo(fake({ diff: async () => ({ base: 'head', files: [FILE] }) })))?.dirty).toBe(true)
  })

  test('repo: a detached head falls back to the short revision', async () => {
    expect((await loadRepo(fake({ detect: async () => ({ ...COPY, branch: null }) })))?.branch).toBe('abc1234')
  })

  test('repo: outside a repository is undefined', async () => {
    expect(await loadRepo(fake({ detect: async () => null }))).toBeUndefined()
  })

  test('repo: a diff that rejects or answers unknown keeps the repo, not dirty', async () => {
    expect(await loadRepo(fake({ diff: boom }))).toEqual({ name: 'dotfiles', branch: 'main', dirty: false })
    expect(await loadRepo(fake({ diff: async () => ({ unknown: 'sandbox' }) }))).toEqual({ name: 'dotfiles', branch: 'main', dirty: false })
  })

  test('repo: a detect that rejects rejects (refresh hides the segment)', async () => {
    await expect(loadRepo(fake({ detect: boom }))).rejects.toThrow('boom')
  })

  test('model: the id, or undefined when empty', async () => {
    expect(await loadModel(fake())).toBe('claude-opus-5-5')
    expect(await loadModel(fake({ model: async () => '' }))).toBeUndefined()
  })

  test('usage: context percent, finite windows, cost', async () => {
    expect(readUsage({ context: { window: 1, percent: 14 }, rateLimits: [{ kind: 'five_hour', percentUsed: 10, resetsAt: 'x' }, { kind: 'seven_day', percentUsed: Number.NaN }], cost: { usd: 0.3 } })).toEqual({
      contextPercent: 14,
      windows: [{ kind: 'five_hour', percentUsed: 10, resetsAt: 'x' }],
      costUsd: 0.3,
    })
    expect(readUsage({ context: { window: 1 }, rateLimits: [] })).toEqual({ contextPercent: undefined, windows: [], costUsd: undefined })
    expect(await loadUsage(fake())).toEqual({ contextPercent: 14, windows: [{ kind: 'five_hour', percentUsed: 10, resetsAt: undefined }], costUsd: 0.3 })
  })

  test('usage: a non-finite number hides its segment instead of printing it', () => {
    const bad = readUsage({ context: { window: 1, percent: Number.POSITIVE_INFINITY }, rateLimits: [{ kind: 'five_hour', percentUsed: Number.POSITIVE_INFINITY }], cost: { usd: Number.POSITIVE_INFINITY } })
    expect(bad).toEqual({ contextPercent: undefined, windows: [], costUsd: undefined })
    expect(readUsage({ context: { window: 1, percent: Number.NaN }, rateLimits: [], cost: { usd: Number.NaN } })).toEqual({ contextPercent: undefined, windows: [], costUsd: undefined })
  })

  test('refresh: everything answers', async () => {
    expect(await refresh(fake())).toEqual({
      repo: { name: 'dotfiles', branch: 'main', dirty: false },
      model: 'claude-opus-5-5',
      contextPercent: 14,
      windows: [{ kind: 'five_hour', percentUsed: 10, resetsAt: undefined }],
      costUsd: 0.3,
    })
  })

  test('refresh: a rejecting vcs hides only the repo', async () => {
    const snap = await refresh(fake({ detect: boom }))
    expect(snap.repo).toBeUndefined()
    expect(snap.model).toBe('claude-opus-5-5')
    expect(snap.contextPercent).toBe(14)
    expect(snap.windows).toHaveLength(1)
  })

  test('refresh: a rejecting cwd hides only the repo', async () => {
    const snap = await refresh(fake({ cwd: boom }))
    expect(snap.repo).toBeUndefined()
    expect(snap.model).toBe('claude-opus-5-5')
  })

  test('refresh: a rejecting model hides only the model', async () => {
    const snap = await refresh(fake({ model: boom }))
    expect(snap.model).toBeUndefined()
    expect(snap.repo?.name).toBe('dotfiles')
    expect(snap.costUsd).toBe(0.3)
  })

  test('refresh: a rejecting usage hides context, windows and cost, not repo and model', async () => {
    const snap = await refresh(fake({ usage: boom }))
    expect(snap.windows).toEqual([])
    expect(snap.contextPercent).toBeUndefined()
    expect(snap.costUsd).toBeUndefined()
    expect(snap.repo?.name).toBe('dotfiles')
    expect(snap.model).toBe('claude-opus-5-5')
  })

  test('refreshRepo: the repo alone, undefined when its source rejects', async () => {
    expect(await refreshRepo(fake())).toEqual({ name: 'dotfiles', branch: 'main', dirty: false })
    expect(await refreshRepo(fake({ detect: boom }))).toBeUndefined()
  })
})
