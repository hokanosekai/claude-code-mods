import { describe, expect, test } from 'claude-code/testing'

import type { Config } from '../hooks/config'
import { KEY, type Entry } from '../hooks/registry'
import { BACKENDS } from '../hooks/backends'
import { isTrusted, resolveClaude, spawn, type SpawnReq } from '../hooks/spawn'
import { port, world } from './harness'
import type { ExecResult } from './harness'

const SENTINEL = 'SENTINEL-BRIEF-9f3a'
const cfg = (over: Partial<Config> = {}): Config => ({
  command: ['/usr/bin/claude'], backend: 'auto', roots: ['/work'], maxSessions: 3, maxWakesPerMin: 6, autoLead: false, envDrop: [], scopes: {}, ...over,
})
const req = (over: Partial<SpawnReq> = {}): SpawnReq => ({
  scope: 'alpha', kind: 'durable', cwd: '/work/a', brief: SENTINEL, group: 'g', args: [], env: {}, spawnedBy: 'user', via: 'command', ...over,
})
const out = (stdout = '', code = 0): ExecResult => ({ code, stdout, stderr: code ? stdout || 'err' : '' })
const NOW = 1000

function setup(over: { env?: Record<string, string>; trusted?: boolean } = {}) {
  const w = world({
    env: { HOME: '/home/u', KITTY_WINDOW_ID: '1', ...over.env },
    files: new Map([['/home/u/.claude.json', JSON.stringify({ projects: { '/work/a': { hasTrustDialogAccepted: over.trusted ?? true } } })]]),
  })
  w.stats = new Map([
    ['/work/a', { kind: 'dir' }],
    ['/work/a/.git', { kind: 'dir' }],
  ])
  w.answers.set('kitty', (a) => (a[2] === 'ls' ? out('[]') : a[2] === 'launch' ? out('42\n') : out()))
  w.answers.set('/bin/sh', (a) => (a[4] === 'tmux' ? out('/usr/bin/tmux\n') : out('', 1)))
  w.answers.set('tmux', (a) => (a[1] === 'has-session' ? out('', 1) : a[1] === 'new-session' ? out('%1\n') : out()))
  return w
}
const entry = (w: any, s = 'alpha') => w.store.get(KEY.entry(s))?.value as Entry | undefined
const pending = (scope: string, since = NOW): Entry => ({
  scope, kind: 'durable', state: 'pending', spawnedBy: 'user', cwd: '/work/x', group: 'g', backend: 'kitty', brief: '', trustWait: false, pendingSince: since,
})
const put = (w: any, e: Entry) => w.store.set(KEY.entry(e.scope), { value: e, version: ++w.versions })
const run = (w: any, r: Partial<SpawnReq> = {}, c: Config = cfg(), dryRun = false) => spawn(port(w), c, req(r), { dryRun, now: NOW })

describe('spawn', () => {
  test('happy path on kitty: reserves, probes, launches, brief stays out of argv', async () => {
    const w = setup()
    const r = await run(w)
    expect(r).toEqual({ ok: true, scope: 'alpha', backend: 'kitty', trustWait: false })
    const kinds = w.execs.filter((a) => a[0] === 'kitty').map((a) => a[2])
    expect(kinds.slice(0, 3)).toEqual(['ls', 'ls', 'launch'])
    const e = entry(w)!
    expect(e).toMatchObject({ state: 'pending', backend: 'kitty', handle: '42', brief: SENTINEL, cwd: '/work/a', trustWait: false })
    expect(w.execs.some((a) => a.some((x) => x.includes(SENTINEL)))).toBe(false)
    expect(w.unmatched).toEqual([])
  })

  test('defaults.command extra args go before the scope args, and are checked', async () => {
    const w = setup()
    await run(w, { args: ['--b'] }, cfg({ command: ['/usr/bin/claude', '--a'] }))
    const l = w.execs.find((a) => a[0] === 'kitty' && a[2] === 'launch')!
    expect(l.indexOf('--a')).toBeGreaterThan(l.indexOf('--settings'))
    expect(l.indexOf('--a')).toBeLessThan(l.indexOf('--b'))
    const bad = await run(setup(), {}, cfg({ command: ['/usr/bin/claude', '--permission-mode=x'] }))
    expect(bad.ok).toBe(false)
  })

  test('the launch carries a fresh nonce that the entry stores', async () => {
    const w = setup()
    await run(w)
    const l = w.execs.find((a) => a[0] === 'kitty' && a[2] === 'launch')!
    const n = l.find((t) => t.startsWith('CREW_NONCE='))!.slice(11)
    expect(n).toMatch(/^[0-9a-f]{32}$/)
    expect(entry(w)?.nonce).toBe(n)
  })

  test('dry-run masks env values but keeps the CREW_ ones', async () => {
    const w = setup()
    const r: any = await run(w, { env: { TOKEN: 'hunter2' } }, cfg(), true)
    expect(r.dryRun).toContain('TOKEN=***')
    expect(r.dryRun.join(' ')).not.toContain('hunter2')
    expect(r.dryRun).toContain('CREW_SCOPE=alpha')
  })

  test('cap reached: no exec', async () => {
    const w = setup()
    for (const s of ['one', 'two', 'three']) put(w, pending(s))
    const r = await run(w)
    expect(r).toEqual({ ok: false, message: 'crew: 3/3 sessions running: one, three, two' })
    expect(w.execs.length).toBe(0)
  })

  test('another pending on the scope: is starting', async () => {
    const w = setup()
    put(w, pending('alpha'))
    expect(await run(w)).toEqual({ ok: false, message: 'alpha is starting' })
    expect(w.execs.length).toBe(0)
  })

  test('live scope: already running', async () => {
    const w = setup()
    put(w, { ...pending('alpha'), state: 'live', owner: { pid: 7, procStart: '', sessionId: 's', address: '' } })
    w.answers.set('ps', out('7\n'))
    expect(await run(w)).toEqual({ ok: false, message: 'alpha is already running' })
  })

  test('over cap after reserve: own reservation deleted', async () => {
    const w = setup()
    put(w, pending('one'))
    put(w, pending('two'))
    let fired = false
    w.beforeWrite = (op, key) => {
      if (op === 'set' && key === KEY.entry('alpha') && !fired) {
        fired = true
        put(w, pending('three'))
      }
    }
    const r = await run(w, {}, cfg({ maxSessions: 3 }))
    expect(r.ok).toBe(false)
    expect(entry(w)).toBeUndefined()
    expect(w.execs.filter((a) => a[0] === 'kitty').length).toBe(0)
  })

  test('kitty launch fails: tmux-detached tried, with its note', async () => {
    const w = setup()
    w.answers.set('kitty', (a) => (a[2] === 'ls' ? out('[]') : out('boom', 1)))
    const r = await run(w)
    expect(r).toEqual({ ok: true, scope: 'alpha', backend: 'tmux-detached', note: 'tmux attach -t crew', trustWait: false })
    expect(entry(w)).toMatchObject({ backend: 'tmux-detached', handle: '%1' })
  })

  test('all backends fail: reservation deleted, both listed', async () => {
    const w = setup()
    w.answers.set('kitty', (a) => (a[2] === 'ls' ? out('[]') : out('k-fail', 1)))
    w.answers.set('tmux', (a) => (a[1] === 'has-session' ? out('', 1) : a[1] === 'new-session' ? out('t-fail', 1) : out()))
    const r = await run(w)
    expect(r.ok).toBe(false)
    const m = (r as any).message as string
    expect(m).toContain('no terminal backend worked')
    expect(m).toContain('kitty: k-fail')
    expect(m).toContain('tmux-detached: t-fail')
    expect(entry(w)).toBeUndefined()
  })

  test('no candidate: run /crew doctor', async () => {
    const w = setup({ env: { KITTY_WINDOW_ID: '' } })
    w.answers.set('/bin/sh', out('', 1))
    const r = await run(w)
    expect(r).toEqual({ ok: false, message: 'crew: no terminal backend found, run /crew doctor' })
    expect(entry(w)).toBeUndefined()
  })

  test('dryRun: line returned, no launch, reservation gone', async () => {
    const w = setup()
    const r: any = await run(w, {}, cfg(), true)
    expect(r.ok).toBe(true)
    expect(r.backend).toBe('kitty')
    expect(r.dryRun).toContain('CREW_SCOPE=alpha')
    expect(r.dryRun.some((x: string) => x.includes(SENTINEL))).toBe(false)
    expect(w.execs.some((a) => a.includes('launch'))).toBe(false)
    expect(entry(w)).toBeUndefined()
    expect(w.versions).toBe(0)
    expect(w.store.size).toBe(0)
  })

  describe('validation: message, no store write, no exec', () => {
    const bad = async (label: string, mutate: (w: any) => void, r: Partial<SpawnReq>, msg: string) => {
      const w = setup()
      mutate(w)
      const res = await run(w, r)
      expect(res.ok, label).toBe(false)
      expect((res as any).message).toContain(msg)
      expect(w.versions).toBe(0)
      expect(w.execs.length).toBe(0)
    }
    test('cwd outside roots', () => bad('', (w) => w.stats.set('/etc', { kind: 'dir' }), { cwd: '/etc' }, '/etc is outside roots'))
    test('symlink resolving outside roots', () =>
      bad('', (w) => w.stats.set('/work/link', { kind: 'dir', realPath: '/etc' }), { cwd: '/work/link' }, '/work/link is outside roots'))
    test('cwd missing', () => bad('', () => {}, { cwd: '/work/none' }, 'not a directory'))
    test('cwd a file', () => bad('', (w) => w.stats.set('/work/f', { kind: 'file' }), { cwd: '/work/f' }, 'not a directory'))
    test('ephemeral without .git', () =>
      bad('', (w) => w.stats.delete('/work/a/.git'), { scope: 'x-tmp', kind: 'ephemeral' }, '.git'))
    test('forbidden arg', () => bad('', () => {}, { args: ['--permission-mode', 'x'] }, '--permission-mode'))
    test('bad scope', () => bad('', () => {}, { scope: 'Bad Name' }, 'invalid scope'))
    test('lead is reserved', () => bad('', () => {}, { scope: 'lead' }, 'invalid scope'))
    test('durable x- prefix', () => bad('', () => {}, { scope: 'x-foo' }, 'invalid scope'))
    test('ephemeral needs x-', () => bad('', () => {}, { scope: 'alpha', kind: 'ephemeral' }, 'invalid ephemeral'))
    test('bad agent', () => bad('', () => {}, { agent: 'a b' }, 'invalid agent'))
    test('bad model', () => bad('', () => {}, { model: '-x' }, 'invalid model'))
  })

  test('a backend that throws: the next candidate is tried', async () => {
    const w = setup()
    const orig = BACKENDS.kitty.probe
    BACKENDS.kitty.probe = async () => {
      throw new Error('kaboom')
    }
    try {
      const r = await run(w)
      expect(r).toMatchObject({ ok: true, backend: 'tmux-detached' })
    } finally {
      BACKENDS.kitty.probe = orig
    }
  })

  test('a throw after the reservation deletes it', async () => {
    const w = setup()
    const r = await run(w, {}, cfg({ command: ['cl-nowhere'] }))
    expect(r).toEqual({ ok: false, message: 'crew: cannot find cl-nowhere on PATH' })
    expect(entry(w)).toBeUndefined()
  })

  test('the session went live during the launch: backend and handle merge into it', async () => {
    const w = setup()
    w.answers.set('kitty', (a) => {
      if (a[2] === 'launch') {
        const cur = entry(w)!
        w.store.set(KEY.entry('alpha'), { value: { ...cur, state: 'live', owner: { pid: 7, procStart: '', sessionId: 's', address: '' } }, version: ++w.versions })
        return out('42\n')
      }
      return a[2] === 'ls' ? out('[]') : out()
    })
    const r = await run(w)
    expect(r.ok).toBe(true)
    expect(entry(w)).toMatchObject({ state: 'live', backend: 'kitty', handle: '42' })
  })

  test('a failed launch evicts the cached claude path', async () => {
    const w = setup({ env: { PATH: '/one' } })
    w.stats!.set('/one/cl-evict', { kind: 'file' })
    w.stats!.set('/two/cl-evict', { kind: 'file' })
    w.answers.set('kitty', (a) => (a[2] === 'ls' ? out('[]') : out('boom', 1)))
    w.answers.set('tmux', out('', 1))
    const c = cfg({ command: ['cl-evict'] })
    expect((await run(w, {}, c)).ok).toBe(false)
    w.env.PATH = '/two'
    expect(await resolveClaude(port(w), c)).toBe('/two/cl-evict')
  })

  test('ephemeral with .git works', async () => {
    const w = setup()
    const r = await run(w, { scope: 'x-tmp', kind: 'ephemeral' })
    expect(r.ok).toBe(true)
    expect(entry(w, 'x-tmp')).toMatchObject({ kind: 'ephemeral', state: 'pending' })
  })

  test('untrusted from a command: ok with trustWait', async () => {
    const w = setup({ trusted: false })
    const r = await run(w)
    expect(r).toMatchObject({ ok: true, trustWait: true })
    expect(entry(w)!.trustWait).toBe(true)
  })

  test('untrusted from a tool or a wake: refused', async () => {
    for (const via of ['tool', 'wake'] as const) {
      const w = setup({ trusted: false })
      expect(await run(w, { via })).toEqual({ ok: false, message: 'open claude once in /work/a first (folder not trusted yet)' })
      expect(w.versions).toBe(0)
      expect(w.execs.length).toBe(0)
    }
  })
})

describe('isTrusted', () => {
  test('CLAUDE_CONFIG_DIR wins over HOME', async () => {
    const w = world({ env: { HOME: '/h', CLAUDE_CONFIG_DIR: '/cfg' }, files: new Map([['/cfg/.claude.json', JSON.stringify({ projects: { '/p': { hasTrustDialogAccepted: true } } })]]) })
    expect(await isTrusted(port(w), '/p')).toBe(true)
    expect(await isTrusted(port(w), '/q')).toBe(false)
  })
  test('unreadable or invalid is false', async () => {
    expect(await isTrusted(port(world({ env: { HOME: '/h' } })), '/p')).toBe(false)
    expect(await isTrusted(port(world({ env: { HOME: '/h' }, files: new Map([['/h/.claude.json', '{']]) })), '/p')).toBe(false)
  })
})

describe('isTrusted ancestors', () => {
  const j = JSON.stringify({ projects: { '/work': { hasTrustDialogAccepted: true }, '/other': { hasTrustDialogAccepted: false } } })
  test('trust via a parent folder', async () => {
    const w = world({ env: { HOME: '/h' }, files: new Map([['/h/.claude.json', j]]) })
    expect(await isTrusted(port(w), '/work/a/b')).toBe(true)
    expect(await isTrusted(port(w), '/other/x')).toBe(false)
    expect(await isTrusted(port(w), '/')).toBe(false)
  })
})

describe('resolveClaude', () => {
  test('absolute command is used as is', async () => {
    expect(await resolveClaude(port(world()), cfg({ command: ['/srv/bin/claude'] }))).toBe('/srv/bin/claude')
  })
  test('PATH scan hit, relative dirs skipped, $SHELL never run, cached', async () => {
    const w = world({ env: { SHELL: '/usr/bin/fish', PATH: 'rel:/a:/b' } })
    w.stats = new Map([['/b/cl-scan', { kind: 'file' }]])
    const c = cfg({ command: ['cl-scan'] })
    expect(await resolveClaude(port(w), c)).toBe('/b/cl-scan')
    expect(await resolveClaude(port(w), c)).toBe('/b/cl-scan')
    expect(w.execs).toEqual([])
  })
  test('cached path that stat no longer finds is evicted', async () => {
    const w = world({ env: { PATH: '/a' } })
    w.stats = new Map([['/a/cl-gone', { kind: 'file' }]])
    const c = cfg({ command: ['cl-gone'] })
    expect(await resolveClaude(port(w), c)).toBe('/a/cl-gone')
    w.stats.clear()
    w.answers.set('/bin/sh', out('/usr/bin/cl-gone\n'))
    expect(await resolveClaude(port(w), c)).toBe('/usr/bin/cl-gone')
  })
  test('sh fallback without -l, fish SHELL never invoked', async () => {
    const w = world({ env: { SHELL: '/usr/bin/fish', PATH: '/nothing' } })
    w.answers.set('/bin/sh', out('/usr/local/bin/cl-sh\n'))
    expect(await resolveClaude(port(w), cfg({ command: ['cl-sh'] }))).toBe('/usr/local/bin/cl-sh')
    expect(w.execs).toEqual([['/bin/sh', '-c', 'command -v "$1"', 'crew', 'cl-sh']])
  })
  test('failure throws', async () => {
    const w = world()
    await expect(resolveClaude(port(w), cfg({ command: ['cl-missing'] }))).rejects.toThrow('crew: cannot find cl-missing on PATH')
  })
})
