import { describe, expect, test } from 'claude-code/testing'

import { parseCrew, runCrew } from '../hooks/command'
import { KEY } from '../hooks/registry'
import { cfg, entryOf, live, ME, NOW, pending, put, putLead, setup } from './crew-world'
import { port } from './harness'

const run = (w: any, args: string, c = cfg()) => runCrew(port(w), args, { cfg: c, now: NOW }).then((r) => r.text)

describe('parseCrew grammar', () => {
  test('each form', () => {
    expect(parseCrew('up')).toEqual({ cmd: 'up', scopes: [], flags: {} })
    expect(parseCrew('up infra web --dry-run')).toEqual({ cmd: 'up', scopes: ['infra', 'web'], flags: { dryRun: true } })
    expect(parseCrew('spawn x-a --cwd /work/x --brief do it')).toEqual({ cmd: 'spawn', scopes: ['x-a'], flags: { cwd: '/work/x', brief: 'do it' } })
    expect(parseCrew('down --all')).toEqual({ cmd: 'down', scopes: [], flags: { all: true } })
    expect(parseCrew('down a b')).toEqual({ cmd: 'down', scopes: ['a', 'b'], flags: {} })
    expect(parseCrew('ls')).toEqual({ cmd: 'ls', scopes: [], flags: {} })
    expect(parseCrew('lead --take')).toEqual({ cmd: 'lead', scopes: [], flags: { take: true } })
    expect(parseCrew('doctor')).toEqual({ cmd: 'doctor', scopes: [], flags: {} })
  })
  test('brief takes the rest of the line verbatim', () => {
    expect(parseCrew('spawn x-a --brief  say "hi" --cwd -x --dry-run now  ')).toEqual({
      cmd: 'spawn', scopes: ['x-a'], flags: { brief: 'say "hi" --cwd -x --dry-run now' },
    })
  })
  test('--brief ending with --dry-run is an error', () => {
    expect(parseCrew('spawn x-a --brief go now --dry-run')).toEqual({ error: 'put flags before --brief' })
    expect(parseCrew('spawn x-a --dry-run --brief go now')).toMatchObject({ flags: { dryRun: true, brief: 'go now' } })
  })
  test('errors', () => {
    const err = (s: string) => (parseCrew(s) as { error: string }).error
    expect(err('')).toContain('/crew up')
    expect(err('nope')).toContain('unknown command')
    expect(err('spawn')).toContain('usage')
    expect(err('spawn x-a --cwd')).toBe('--cwd needs a value')
    expect(err('spawn x-a --cwd --dry-run')).toBe('--cwd needs a value')
    expect(err('spawn x-a --brief')).toContain('needs a text')
    expect(err('up --bogus')).toContain('not a flag')
    expect(err('up --take')).toBe('--take is not a flag of /crew up')
    expect(err('ls extra')).toContain('takes no scope')
    expect(err('down a --all')).toContain('not both')
  })
})

describe('config error', () => {
  test('every command but doctor answers the same line', async () => {
    const w = setup()
    for (const a of ['up', 'spawn x-a', 'down --all', 'ls', 'lead']) {
      expect((await runCrew(port(w), a, { cfg: null, cfgError: 'boom', now: NOW })).text).toBe('crew.toml has errors, run /crew doctor')
    }
    const d = await runCrew(port(w), 'doctor', { cfg: null, cfgError: 'boom', cfgPath: '/c/crew.toml', now: NOW })
    expect(d.text).toContain('boom')
  })
})

describe('up', () => {
  test('autostart scopes, one already running', async () => {
    const w = setup()
    put(w, live('infra', 2000))
    const t = await run(w, 'up')
    expect(t.split('\n')).toEqual(['infra: already running', 'web: started (kitty)'])
    expect(entryOf(w, 'web')).toMatchObject({ state: 'pending', spawnedBy: 'user', brief: 'brief of web', group: 'g' })
    expect(entryOf(w, 'tools')).toBeUndefined()
  })
  test('duplicate names start once', async () => {
    expect(await run(setup(), 'up web web')).toBe('web: started (kitty)')
  })
  test('a session owning an entry is recorded as the spawner', async () => {
    const w = setup()
    put(w, live('me', 1000, { owner: ME }))
    await run(w, 'up web')
    expect(entryOf(w, 'web')).toMatchObject({ spawnedBy: 'me', spawner: { pid: 1000, procStart: 'file:1000' } })
  })
  test('unknown scope and untrusted wait line', async () => {
    const w = setup()
    expect(await run(w, 'up ghost tools')).toBe('ghost: unknown scope\ntools: waits for your trust confirmation in its tab')
  })
  test('dry run shows the quoted line and backend, starts nothing', async () => {
    const w = setup()
    const t = await run(w, 'up infra --dry-run')
    expect(t).toMatch(/^infra: .*'\/usr\/bin\/claude'.* via kitty$/)
    expect(w.execs.some((a) => a[2] === 'launch')).toBe(false)
    expect(entryOf(w, 'infra')).toBeUndefined()
  })
})

describe('spawn', () => {
  test('ephemeral from a non-lead is refused', async () => {
    const w = setup()
    expect(await run(w, 'spawn x-a --cwd /work/x --brief go')).toContain('only the lead')
    expect(entryOf(w, 'x-a')).toBeUndefined()
  })
  test('an x- name without --cwd uses the scratch folder', async () => {
    const w = setup()
    putLead(w, ME)
    w.stats!.set('/scratch', { kind: 'dir' })
    w.files.set('/home/u/.claude.json', JSON.stringify({ projects: { '/scratch': { hasTrustDialogAccepted: true } } }))
    expect(await run(w, 'spawn x-a --brief go', cfg({ scratch: '/scratch' }))).toBe('x-a: started (kitty)')
    expect(entryOf(w, 'x-a')).toMatchObject({ kind: 'ephemeral', cwd: '/scratch' })
  })
  test('lead without --brief is refused, with both it starts', async () => {
    const w = setup()
    putLead(w, ME)
    expect(await run(w, 'spawn x-a --cwd /work/x')).toContain('needs --brief')
    expect(await run(w, 'spawn x-a --brief go')).toContain('x- needs cwd (or set [defaults] scratch)')
    expect(await run(w, 'spawn x-a --cwd /work/x --brief go')).toBe('x-a: started (kitty)')
    expect(entryOf(w, 'x-a')).toMatchObject({ kind: 'ephemeral', group: 'x', brief: 'go' })
  })
  test('durable name works like up, with an extra brief', async () => {
    const w = setup()
    expect(await run(w, 'spawn web --brief more')).toBe('web: started (kitty)')
    expect(entryOf(w, 'web')?.brief).toBe('brief of web\n\nmore')
    expect(await run(w, 'spawn web --cwd /work/x')).toContain('only applies to ephemeral')
  })
  test('unknown name', async () => {
    expect(await run(setup(), 'spawn ghost')).toBe('ghost: unknown scope (ephemeral names start with x-)')
  })
})

describe('down', () => {
  test('--all refused when the caller owns an entry; CREW_SCOPE alone does not count', async () => {
    const w = setup({ env: { CREW_SCOPE: 'infra' } })
    put(w, live('web', 2000))
    expect(await run(w, 'down --all')).toContain('web: close requested')
    const w2 = setup()
    put(w2, live('me', 1000, { owner: ME }))
    put(w2, live('web', 2000))
    const refused = await run(w2, 'down --all')
    expect(refused).toContain('crew did not start')
    expect(refused).not.toContain('crew: crew:')
    expect(refused).not.toContain(': crew: ')
    expect(refused.startsWith('crew: ')).toBe(false)
    expect(w2.sent).toEqual([])
  })
  test('cap refusal carries no inner crew prefix', async () => {
    const w = setup()
    put(w, live('a', 2000))
    put(w, live('b', 3000))
    const t = await run(w, 'up web', cfg({ maxSessions: 2 }))
    expect(t).toContain('web: 2/2 sessions running')
    expect(t).not.toContain('crew: crew:')
    expect(t).not.toContain(': crew: ')
  })
  test('duplicate names are closed once', async () => {
    const w = setup()
    put(w, live('alpha', 2000))
    expect((await run(w, 'down alpha alpha')).match(/alpha: close requested/g)).toHaveLength(1)
  })
  test('--all order: ephemerals, durables, the lead last', async () => {
    const w = setup()
    put(w, live('alpha', 2000))
    put(w, live('lead', 3000))
    put(w, live('x-one', 4000, { kind: 'ephemeral', spawnedBy: 'lead' }))
    put(w, live('zeta', 5000))
    putLead(w, { pid: 3000, procStart: '', sessionId: 's3000', address: 'uds:/run/3000.sock' })
    const t = await run(w, 'down --all')
    const order = t.split('\n').filter((l) => l.includes('close requested')).map((l) => l.split(':')[0])
    expect(order).toEqual(['x-one', 'alpha', 'zeta', 'lead'])
    expect(t).toContain('two-phase')
  })
  test('a close that throws for one scope does not stop the others', async () => {
    const w = setup()
    const o = (pid: number) => ({ owner: { pid, procStart: 'ps:T0', sessionId: `s${pid}`, address: '' }, closeRequestedAt: 1 })
    put(w, live('alpha', 2000, o(2000)))
    put(w, live('zeta', 3000, o(3000)))
    w.answers.set('ps', (a) => ({ code: 0, stdout: a[2] === 'args=' ? 'claude\n' : a[2] === 'lstart=' ? 'T0\n' : `${a[a.length - 1].split(',').join('\n')}\n`, stderr: '' }))
    w.answers.set('kill', (a) => {
      if (a[2] === '2000') throw new Error('kill exploded')
      return { code: 0, stdout: '', stderr: '' }
    })
    const t = await run(w, 'down alpha zeta')
    expect(t).toContain('alpha: kill exploded')
    expect(t).toContain('zeta: zeta did not exit in time: sent SIGTERM to pid 3000')
  })
  test('listed scopes go through close, never the caller', async () => {
    const w = setup()
    put(w, live('me', 1000, { owner: ME }))
    put(w, live('alpha', 2000))
    const t = await run(w, 'down alpha me ghost')
    expect(t).toContain('alpha: close requested for alpha')
    expect(t).toContain('me: this is your own session')
    expect(t).toContain('ghost: ghost is not running')
  })
})

describe('ls', () => {
  test('empty', async () => {
    expect(await run(setup(), 'ls')).toBe('no crew sessions')
  })
  test('rows: pending, live, waiting for trust, no lead, close requested', async () => {
    const w = setup()
    put(w, live('infra', 2000, { closeRequestedAt: NOW - 1000 }))
    put(w, pending('web'))
    put(w, pending('tools', { trustWait: true }))
    put(w, live('x-orphan', 4000, { kind: 'ephemeral', spawnedBy: 'ghostlead', startedAt: NOW - 2 * 3600_000 }))
    putLead(w, { pid: 2000, procStart: '', sessionId: 's', address: '' })
    const lines = (await run(w, 'ls')).split('\n')
    expect(lines[0]).toBe('lead: infra | 4/8 sessions')
    expect(lines[1]).toBe('scope | state | backend | group | since | note')
    expect(lines.slice(2)).toEqual([
      'infra | live | kitty | g | 3m | close requested',
      'tools | waiting for trust | kitty | g | 12s |',
      'web | pending | kitty | g | 12s |',
      'x-orphan | live | kitty | g | 2h | no lead',
    ])
  })
})

describe('lead', () => {
  test('free lead is taken without --take', async () => {
    const w = setup()
    expect(await run(w, 'lead')).toBe('no lead was set: you are now the lead')
    expect(w.store.get(KEY.lead)?.value).toMatchObject({ owner: { pid: 1000 } })
    expect(await run(w, 'lead')).toBe('you are the lead')
  })
  test('a held lead is shown, --take reports the previous holder', async () => {
    const w = setup()
    put(w, live('infra', 2000))
    putLead(w, { pid: 2000, procStart: '', sessionId: 's2000', address: 'uds:/run/2000.sock' })
    expect(await run(w, 'lead')).toBe('lead: infra (run /crew lead --take to take it)')
    expect(await run(w, 'lead --take')).toBe('you are now the lead (was infra)')
    expect(w.sent[0].to).toBe('uds:/run/2000.sock')
    expect(await run(w, 'lead --take')).toBe('you are the lead')
  })
})

describe('@group', () => {
  const grouped = () => {
    const c = cfg()
    c.scopes.infra.group = 'core'
    c.scopes.web.group = 'core'
    c.scopes.tools.group = 'other'
    return c
  }
  test('up @group starts every scope of the group, once', async () => {
    const w = setup()
    put(w, live('infra', 2000))
    const t = await run(w, 'up @core web', grouped())
    expect(t.split('\n')).toEqual(['infra: already running', 'web: started (kitty)'])
  })
  test('unknown group lists the groups', async () => {
    expect(await run(setup(), 'up @nope', grouped())).toBe('@nope: unknown group (groups: core, other)')
  })
  test('unknown group next to a good scope still starts the good one', async () => {
    const t = await run(setup(), 'up @nope web', grouped())
    expect(t.split('\n')).toEqual(['@nope: unknown group (groups: core, other)', 'web: started (kitty)'])
  })
})

describe('paused pairs', () => {
  const pair = (w: any, from: string, to: string, stamps: number[]) => void w.store.set(KEY.pair(from, to), { value: { stamps }, version: ++w.versions })
  test('ls shows a pair over its limit and when it resumes', async () => {
    const w = setup()
    put(w, live('infra', 2000))
    pair(w, 'web', 'infra', [NOW - 600_000, NOW - 500_000, NOW - 400_000])
    const t = await run(w, 'ls', cfg({ pairLimit: 3 }))
    expect(t).toContain('paused pairs:\n  web -> infra (resumes in 50m)')
  })
  test('a pair under its limit or past the hour is not listed', async () => {
    const w = setup()
    put(w, live('infra', 2000))
    pair(w, 'web', 'infra', [NOW - 600_000, NOW - 500_000])
    pair(w, 'infra', 'web', [NOW - 4_000_000, NOW - 4_000_001, NOW - 4_000_002])
    expect(await run(w, 'ls', cfg({ pairLimit: 3 }))).not.toContain('paused')
  })
  test('down clears the pairs of that scope only', async () => {
    const w = setup()
    put(w, live('infra', 2000))
    pair(w, 'web', 'infra', [1])
    pair(w, 'infra', 'tools', [1])
    pair(w, 'web', 'tools', [1])
    await run(w, 'down infra')
    expect([...w.store.keys()].filter((k) => k.startsWith(KEY.pairPrefix))).toEqual([KEY.pair('web', 'tools')])
  })
})
