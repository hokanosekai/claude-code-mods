import { describe, expect, test } from 'claude-code/testing'

import { runTool, TOOLS } from '../hooks/tools'
import { cfg, entryOf, live, ME, NOW, put, putLead, setup } from './crew-world'
import { port } from './harness'

const call = (w: any, name: string, input: unknown, c = cfg()) => runTool(port(w), name, input, { cfg: c, now: NOW })
const GOOD = { scope: 'x-a', cwd: '/work/x', brief: 'do it' }

describe('tools', () => {
  test('declares the three tools', () => {
    expect(TOOLS.map((t) => t.name)).toEqual(['crew_spawn', 'crew_close', 'crew_list'])
  })

  test('crew_spawn: a non-lead is refused', async () => {
    const w = setup()
    const r = await call(w, 'crew_spawn', GOOD)
    expect(r.isError).toBe(true)
    expect(r.text).toBe('crew: only the lead can start sessions')
    expect(entryOf(w, 'x-a')).toBeUndefined()
  })

  test('crew_spawn: the lead starts an ephemeral', async () => {
    const w = setup()
    putLead(w, ME)
    const r = await call(w, 'crew_spawn', GOOD)
    expect(r).toEqual({ text: '<data>x-a</data> started (kitty)' })
    expect(entryOf(w, 'x-a')).toMatchObject({ kind: 'ephemeral', group: 'x', brief: 'do it' })
  })

  test('crew_spawn: durable names, extra keys, bad types and sizes are refused', async () => {
    const w = setup()
    putLead(w, ME)
    expect((await call(w, 'crew_spawn', { ...GOOD, scope: 'nope' })).text).toContain('unknown scope nope')
    expect((await call(w, 'crew_spawn', { ...GOOD, args: ['--x'] })).text).toBe('crew: unexpected field "args"')
    expect((await call(w, 'crew_spawn', { ...GOOD, brief: 5 })).text).toContain('brief must be a non-empty string')
    expect((await call(w, 'crew_spawn', { ...GOOD, brief: 'a'.repeat(8001) })).text).toContain('too long')
    expect((await call(w, 'crew_spawn', { ...GOOD, cwd: 'x'.repeat(4097) })).text).toContain('too long')
    expect((await call(w, 'crew_spawn', { ...GOOD, cwd: 'rel' })).text).toContain('absolute')
    expect((await call(w, 'crew_spawn', { scope: 'x-a' })).text).toBe('crew: x- needs cwd (or set [defaults] scratch)')
    expect((await call(w, 'crew_spawn', 'nope')).isError).toBe(true)
    expect(w.execs.filter((a) => a[2] === 'launch')).toEqual([])
  })

  test('crew_spawn: an x- name without cwd runs in the scratch folder', async () => {
    const w = setup()
    putLead(w, ME)
    const c = cfg({ scratch: '/scratch' })
    w.stats!.set('/scratch', { kind: 'dir' })
    w.files.set('/home/u/.claude.json', JSON.stringify({ projects: { '/scratch': { hasTrustDialogAccepted: true } } }))
    const r = await call(w, 'crew_spawn', { scope: 'x-a', brief: 'look' }, c)
    expect(r).toEqual({ text: '<data>x-a</data> started (kitty)' })
    expect(entryOf(w, 'x-a')).toMatchObject({ kind: 'ephemeral', cwd: '/scratch' })
  })

  test('crew_spawn: the scratch folder needs no .git and no root, but must be trusted and exist', async () => {
    const w = setup()
    putLead(w, ME)
    const c = cfg({ scratch: '/scratch' })
    expect((await call(w, 'crew_spawn', { scope: 'x-a', brief: 'b' }, c)).text).toContain('/scratch is not a directory')
    w.stats!.set('/scratch', { kind: 'dir' })
    expect((await call(w, 'crew_spawn', { scope: 'x-a', brief: 'b' }, c)).text).toBe('crew: <data>open claude once in /scratch first (folder not trusted yet)</data>')
    expect(entryOf(w, 'x-a')).toBeUndefined()
  })

  test('crew_spawn: an explicit cwd still wins and keeps the git and roots rules', async () => {
    const w = setup()
    putLead(w, ME)
    const c = cfg({ scratch: '/scratch' })
    w.stats!.set('/scratch', { kind: 'dir' })
    expect((await call(w, 'crew_spawn', { ...GOOD, cwd: '/scratch' }, c)).text).toContain('outside roots')
    expect((await call(w, 'crew_spawn', GOOD, c)).text).toBe('<data>x-a</data> started (kitty)')
  })

  test('crew_spawn: agent and model must appear in a configured scope', async () => {
    const w = setup()
    putLead(w, ME)
    const c = cfg()
    c.scopes.infra.agent = 'ops'
    expect((await call(w, 'crew_spawn', { ...GOOD, agent: 'evil' }, c)).text).toBe('crew: agent "evil" is not used by any configured scope')
    expect((await call(w, 'crew_spawn', { ...GOOD, model: 'opus' }, c)).text).toContain('model "opus" is not used')
    expect((await call(w, 'crew_spawn', { ...GOOD, agent: 'ops' }, c)).isError).toBeUndefined()
  })

  test('crew_spawn: spawner is recorded when the lead owns an entry', async () => {
    const w = setup()
    put(w, live('me', 1000, { owner: ME }))
    putLead(w, ME)
    await call(w, 'crew_spawn', GOOD)
    expect(entryOf(w, 'x-a')).toMatchObject({ spawnedBy: 'me', spawner: { pid: 1000, procStart: 'file:1000' } })
  })

  test('crew_spawn: an untrusted folder is refused by spawn', async () => {
    const w = setup()
    putLead(w, ME)
    w.files.set('/home/u/.claude.json', JSON.stringify({ projects: {} }))
    const r = await call(w, 'crew_spawn', GOOD)
    expect(r.isError).toBe(true)
    expect(r.text).toContain('open claude once in /work/x')
  })

  describe('configured scopes', () => {
    const launches = (w: any) => w.execs.filter((a: string[]) => a[2] === 'launch')

    test('the lead starts a configured scope with its crew.toml settings', async () => {
      const w = setup()
      putLead(w, ME)
      const c = cfg()
      c.scopes.infra.agent = 'ops'
      c.scopes.infra.model = 'sonnet'
      const r = await call(w, 'crew_spawn', { scope: 'infra' }, c)
      expect(r.isError).toBeUndefined()
      expect(r.text).toBe('<data>infra</data> started (kitty)')
      const argv = launches(w)[0].join(' ')
      expect(argv).toContain('/work/infra')
      expect(argv).toContain('ops')
      expect(argv).toContain('sonnet')
      expect(entryOf(w, 'infra')).toMatchObject({ kind: 'durable', group: 'g', brief: 'brief of infra' })
    })

    test('a non-lead is refused', async () => {
      const w = setup()
      const r = await call(w, 'crew_spawn', { scope: 'infra' })
      expect(r).toEqual({ text: 'crew: only the lead can start sessions', isError: true })
      expect(launches(w)).toEqual([])
    })

    test('cwd, agent and model are refused for a configured scope', async () => {
      const w = setup()
      putLead(w, ME)
      for (const k of ['cwd', 'agent', 'model']) {
        const r = await call(w, 'crew_spawn', { scope: 'infra', [k]: k === 'cwd' ? '/work/x' : 'ops' })
        expect(r).toEqual({ text: 'crew: infra is configured in crew.toml: cwd, agent and model come from there', isError: true })
      }
      expect(launches(w)).toEqual([])
    })

    test('an extra brief is appended after a blank line', async () => {
      const w = setup()
      putLead(w, ME)
      await call(w, 'crew_spawn', { scope: 'web', brief: 'more' })
      expect(entryOf(w, 'web')).toMatchObject({ brief: 'brief of web\n\nmore' })
    })

    test('records the lead as spawner', async () => {
      const w = setup()
      put(w, live('me', 1000, { owner: ME }))
      putLead(w, ME)
      await call(w, 'crew_spawn', { scope: 'web' })
      expect(entryOf(w, 'web')).toMatchObject({ spawnedBy: 'me', spawner: { pid: 1000, procStart: 'file:1000' } })
    })

    test('an already running scope is reported', async () => {
      const w = setup()
      put(w, live('infra', 2000))
      putLead(w, ME)
      const r = await call(w, 'crew_spawn', { scope: 'infra' })
      expect(r.isError).toBe(true)
      expect(r.text).toContain('infra is already running')
    })

    test('an untrusted configured folder is refused', async () => {
      const w = setup()
      putLead(w, ME)
      w.files.set('/home/u/.claude.json', JSON.stringify({ projects: {} }))
      const r = await call(w, 'crew_spawn', { scope: 'infra' })
      expect(r.isError).toBe(true)
      expect(r.text).toContain('open claude once in /work/infra')
    })

    test('an unknown name lists the configured scopes', async () => {
      const w = setup()
      putLead(w, ME)
      const r = await call(w, 'crew_spawn', { scope: 'nope' })
      expect(r).toEqual({ text: 'crew: unknown scope nope (configured: infra, web, tools; ephemeral names start with x-)', isError: true })
    })

    test('the schema asks cwd and brief only for x- names', () => {
      const t = TOOLS.find((x) => x.name === 'crew_spawn') as any
      expect(t.inputSchema.required).toEqual(['scope'])
      expect(t.description).toContain('configured')
    })
  })


  test('crew_close: a plain session cannot close a durable one, the lead can, never itself', async () => {
    const w = setup()
    put(w, live('alpha', 2000))
    put(w, live('me', 1000, { owner: ME }))
    const denied = await call(w, 'crew_close', { scope: 'alpha' })
    expect(denied).toEqual({ text: 'crew: <data>not allowed to close alpha</data>', isError: true })
    putLead(w, ME)
    expect((await call(w, 'crew_close', { scope: 'alpha' })).text).toContain('close requested for alpha')
    expect((await call(w, 'crew_close', { scope: 'me' })).text).toBe('crew: cannot close your own session')
    expect((await call(w, 'crew_close', { scope: 'Bad Name' })).isError).toBe(true)
  })

  test('crew_list wraps compact JSON in <data>', async () => {
    const w = setup()
    putLead(w, ME)
    put(w, live('infra', 2000))
    const r = await call(w, 'crew_list', {})
    expect(r.isError).toBeUndefined()
    expect(r.text.startsWith('<data>{')).toBe(true)
    expect(r.text.endsWith('}</data>')).toBe(true)
    expect(JSON.parse(r.text.slice(6, -7))).toEqual({
      lead: 'lead: hand-started pid 1000'.slice(6), active: 1, max: 8, sessions: [{ scope: 'infra', state: 'live', backend: 'kitty', group: 'g', since: '3m', note: '' }],
      configured: [{ scope: 'infra', group: 'g', running: true }, { scope: 'web', group: 'g', running: false }, { scope: 'tools', group: 'g', running: false }],
    })
    expect((await call(w, 'crew_list', { a: 1 })).isError).toBe(true)
  })

  test('no config: every tool errors', async () => {
    const r = await runTool(port(setup()), 'crew_list', {}, { cfg: null, now: NOW })
    expect(r.isError).toBe(true)
    expect(r.text.startsWith('crew: ')).toBe(true)
  })
})

describe('crew_list for crew sessions', () => {
  const OTHER = { pid: 5000, procStart: '', sessionId: 's5', address: 'uds:/run/lead.sock' }
  test('a scope session lists only the scopes that accept it, with lead, state, group, first brief line, nothing internal', async () => {
    const w = setup()
    putLead(w, OTHER)
    put(w, live('web', 1000, { owner: ME, cwd: '/secret/cwd' }))
    put(w, live('x-a', 4000, { kind: 'ephemeral', group: 'x', brief: 'SECRET BRIEF' }))
    const c = cfg()
    c.scopes.infra.acceptFrom = ['*']
    c.scopes.tools.acceptFrom = ['web']
    c.scopes.web.acceptFrom = ['lead']
    const nobody = cfg().scopes.tools
    c.scopes.hidden = { ...nobody, name: 'hidden', acceptFrom: ['lead'] }
    const r = await call(w, 'crew_list', {}, c)
    expect(r.isError).toBeUndefined()
    expect(JSON.parse(r.text.slice(6, -7))).toEqual({
      lead: 'live',
      scopes: [
        { scope: 'infra', state: 'stopped', group: 'g', brief: 'brief of infra' },
        { scope: 'tools', state: 'stopped', group: 'g', brief: 'brief of tools' },
      ],
    })
    for (const bad of ['/secret', 'SECRET BRIEF', 'pid', 'backend', 'max', 'configured', 'hidden', 'x-a']) expect(r.text).not.toContain(bad)
  })
  test('a session that is neither lead nor a scope is refused', async () => {
    const w = setup()
    putLead(w, OTHER)
    const r = await call(w, 'crew_list', {})
    expect(r).toEqual({ text: 'crew: only crew sessions can list the crew', isError: true })
  })
  test('the lead keeps the full view', async () => {
    const w = setup()
    putLead(w, ME)
    expect(JSON.parse((await call(w, 'crew_list', {})).text.slice(6, -7))).toHaveProperty('configured')
  })
})

describe('crew_spawn @group', () => {
  const grouped = () => {
    const c = cfg()
    c.scopes.infra.group = 'core'
    c.scopes.web.group = 'core'
    return c
  }
  test('the lead starts a whole group', async () => {
    const w = setup()
    putLead(w, ME)
    const r = await call(w, 'crew_spawn', { scope: '@core' }, grouped())
    expect(r).toEqual({ text: '<data>infra: started (kitty)\nweb: started (kitty)</data>' })
    expect(entryOf(w, 'infra')).toMatchObject({ state: 'pending' })
  })
  test('a non-lead is refused, an unknown group and extra fields are errors', async () => {
    const w = setup()
    expect((await call(w, 'crew_spawn', { scope: '@core' }, grouped())).text).toBe('crew: only the lead can start sessions')
    putLead(w, ME)
    const bad = await call(w, 'crew_spawn', { scope: '@nope' }, grouped())
    expect(bad.isError).toBe(true)
    expect(bad.text).toContain('unknown group')
    expect((await call(w, 'crew_spawn', { scope: '@core', brief: 'x' }, grouped())).text).toContain('takes the group alone')
  })
})
