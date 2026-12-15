import { describe, expect, test } from 'claude-code/testing'

import { entryOf, putLead, setup } from './crew-world'
import { boot, engine, port, report, start, world } from './harness'
import { KEY } from '../hooks/registry'
import { resetStarted } from '../hooks/lifecycle'
import { commandHook } from '../hooks/register'
import { USER_ORIGINS } from '../hooks/command'

// Each ops test loads an inline plugin: it must be self-contained (closes over nothing of this file) and writes
// its result as one '@@'-prefixed JSON ui.log line, which report(w) reads. $ is only used inline, never passed.
describe('smoke', () => {
  // The plugin under test is this mod: the host loads hooks/register.ts and fails the test on a load error.
  test('the mod loads and the session starts with it present', async ($, on) => {
    boot(on, { sessionId: 'abc' })
    const r: any = await start($)
    expect(r.sessionId).toBe('abc')
    expect(r.cwd).toBe('/work')
  })
})

describe('harness', () => {
  test('store: a conditional set on a stale version misses, a current one lands', {
    plugins: [{ name: 'probe', register(on) {
      on('session.start', async ($, e, next) => {
        await $.store.set('k', 1)
        const v: any = await $.store.get('k', { isVersioned: true })
        const stale = await $.store.set('k', 2, { ifVersion: v.version + 5 })
        const fresh = await $.store.set('k', 3, { ifVersion: v.version })
        await $.ui.log('@@' + JSON.stringify({ v, stale, fresh }), { to: 'debug' })
        return next(e)
      })
    } }],
  }, async ($, on) => {
    const w = boot(on)
    await start($)
    const r = report(w)
    expect(r.v.value).toBe(1)
    expect(r.stale).toEqual({ isSet: false, version: r.v.version })
    expect(r.fresh.isSet).toBe(true)
    expect(w.store.get('k')?.value).toBe(3)
  })

  test('store: racing makes a conditional write miss', {
    plugins: [{ name: 'probe', register(on) {
      on('session.start', async ($, e, next) => {
        const r = await $.store.set('k', 1, { ifVersion: 0 })
        await $.ui.log('@@' + JSON.stringify(r), { to: 'debug' })
        return next(e)
      })
    } }],
  }, async ($, on) => {
    const w = boot(on, { racing: k => k === 'k' })
    await start($)
    expect(report(w).isSet).toBe(false)
    expect(w.store.has('k')).toBe(false)
  })

  test('store: lock failures reject the next N versioned writes', {
    plugins: [{ name: 'probe', register(on) {
      on('session.start', async ($, e, next) => {
        const first = await $.store.set('k', 1, { ifVersion: 0 }).then(() => 'ok', () => 'rejected')
        const second = await $.store.set('k', 1, { ifVersion: 0 })
        await $.ui.log('@@' + JSON.stringify({ first, second }), { to: 'debug' })
        return next(e)
      })
    } }],
  }, async ($, on) => {
    const w = boot(on, { storeLockFails: 1 })
    await start($)
    const r = report(w)
    expect(r.first).toBe('rejected')
    expect(r.second.isSet).toBe(true)
  })

  test('process.run records argv and looks answers up by full argv, then argv[0]', {
    plugins: [{ name: 'probe', register(on) {
      on('session.start', async ($, e, next) => {
        const a = await $.process.run(['git', 'status'])
        const b = await $.process.run(['ps', '-p', '1'])
        const c = await $.process.run(['nope'])
        await $.ui.log('@@' + JSON.stringify([a, b, c]), { to: 'debug' })
        return next(e)
      })
    } }],
  }, async ($, on) => {
    const w = boot(on)
    w.answers.set('git status', { code: 0, stdout: 'clean', stderr: '' })
    w.answers.set('ps', argv => ({ code: 0, stdout: `n${argv.length}`, stderr: '' }))
    await start($)
    const r = report(w)
    expect(r[0].stdout).toBe('clean')
    expect(r[1].stdout).toBe('n3')
    expect(r[2].exitCode).toBe(127)
    expect(w.execs.slice(0, 3)).toEqual([['git', 'status'], ['ps', '-p', '1'], ['nope']])
  })

  test('fs.read: a hit answers, a miss is denied', {
    plugins: [{ name: 'probe', register(on) {
      on('session.start', async ($, e, next) => {
        const hit = await $.fs.read('/a')
        const miss = await $.fs.read('/missing').then(() => 'read', () => 'denied')
        await $.ui.log('@@' + JSON.stringify({ hit, miss }), { to: 'debug' })
        return next(e)
      })
    } }],
  }, async ($, on) => {
    const w = boot(on, { files: new Map([['/a', 'hello']]) })
    await start($)
    expect(report(w)).toEqual({ hit: 'hello', miss: 'denied' })
  })

  test('session.send and prompt.submit are captured', async ($, on) => {
    const w = boot(on)
    expect(await $.session.send({ to: 'uds:/x.sock', text: 'hi' } as any)).toEqual({ isDelivered: true })
    await $.prompt.submit({ text: 'go' } as any)
    expect(w.sent).toEqual([{ to: 'uds:/x.sock', text: 'hi' }])
    expect(w.submitted).toEqual(['go'])
  })

  test('identity and clock: hookEnv, session id, sleep advances now', {
    plugins: [{ name: 'probe', register(on) {
      on('session.start', async ($, e, next) => {
        const pid = (await $.process.hookEnv()).CLAUDE_PID
        const id = await $.session.id()
        await $.clock.sleep(50)
        await $.ui.log('@@' + JSON.stringify({ pid, id, now: await $.clock.now() }), { to: 'debug' })
        return next(e)
      })
    } }],
  }, async ($, on) => {
    const w = boot(on, { sessionId: 'abc', hookEnv: { CLAUDE_PID: '7' }, now: 100 })
    await start($)
    expect(report(w)).toEqual({ pid: '7', id: 'abc', now: 150 })
  })

  test('store.get plain: the value, undefined for an unset key', {
    plugins: [{ name: 'probe', register(on) {
      on('session.start', async ($, e, next) => {
        await $.store.set('k', { a: 1 })
        const got = await $.store.get('k')
        const unset = (await $.store.get('nope')) === undefined
        await $.ui.log('@@' + JSON.stringify({ got, unset }), { to: 'debug' })
        return next(e)
      })
    } }],
  }, async ($, on) => {
    const w = boot(on)
    await start($)
    expect(report(w)).toEqual({ got: { a: 1 }, unset: true })
  })

  test('store.keys lists keys in insertion order', {
    plugins: [{ name: 'probe', register(on) {
      on('session.start', async ($, e, next) => {
        await $.store.set('b', 1)
        await $.store.set('a', 2)
        await $.store.set('c', 3)
        await $.ui.log('@@' + JSON.stringify(await $.store.keys()), { to: 'debug' })
        return next(e)
      })
    } }],
  }, async ($, on) => {
    const w = boot(on)
    await start($)
    expect(report(w)).toEqual(['b', 'a', 'c'])
  })

  test('store.delete: plain, versioned hit, versioned miss on a missing key', {
    plugins: [{ name: 'probe', register(on) {
      on('session.start', async ($, e, next) => {
        await $.store.set('p', 1)
        await $.store.delete('p')
        await $.store.set('v', 1)
        const v: any = await $.store.get('v', { isVersioned: true })
        const hit = await $.store.delete('v', { ifVersion: v.version })
        const missing = await $.store.delete('gone', { ifVersion: 0 })
        await $.ui.log('@@' + JSON.stringify({ hit, missing }), { to: 'debug' })
        return next(e)
      })
    } }],
  }, async ($, on) => {
    const w = boot(on)
    await start($)
    const r = report(w)
    expect(r.hit.isDeleted).toBe(true)
    expect(r.missing).toEqual({ isDeleted: false, version: 0 })
    expect(w.store.size).toBe(0)
    expect(w.versions).toBe(r.hit.version) // the missing delete did not bump
  })

  test('store.delete: racing makes a versioned delete miss', {
    plugins: [{ name: 'probe', register(on) {
      on('session.start', async ($, e, next) => {
        await $.store.set('k', 1)
        const v: any = await $.store.get('k', { isVersioned: true })
        const r = await $.store.delete('k', { ifVersion: v.version })
        await $.ui.log('@@' + JSON.stringify(r), { to: 'debug' })
        return next(e)
      })
    } }],
  }, async ($, on) => {
    const w = boot(on, { racing: k => k === 'k' })
    await start($)
    expect(report(w).isDeleted).toBe(false)
    expect(w.store.has('k')).toBe(true)
  })

  test('store.delete: lock failures reject a versioned delete', {
    plugins: [{ name: 'probe', register(on) {
      on('session.start', async ($, e, next) => {
        await $.store.set('k', 1)
        const first = await $.store.delete('k', { ifVersion: 1 }).then(() => 'ok', () => 'rejected')
        const second = await $.store.delete('k', { ifVersion: 1 })
        await $.ui.log('@@' + JSON.stringify({ first, second }), { to: 'debug' })
        return next(e)
      })
    } }],
  }, async ($, on) => {
    const w = boot(on, { storeLockFails: 1 })
    await start($)
    const r = report(w)
    expect(r.first).toBe('rejected')
    expect(r.second.isDeleted).toBe(true)
  })

  test('ui.toast is captured', {
    plugins: [{ name: 'probe', register(on) {
      on('session.start', async ($, e, next) => {
        await $.ui.toast('hello')
        return next(e)
      })
    } }],
  }, async ($, on) => {
    const w = boot(on)
    await start($)
    expect(w.toasts).toEqual(['hello'])
  })

  test('env.get answers from w.env', {
    plugins: [{ name: 'probe', register(on) {
      on('session.start', async ($, e, next) => {
        const set = await $.env.get('CREW_SCOPE')
        const unset = (await $.env.get('NOPE')) === undefined
        await $.ui.log('@@' + JSON.stringify({ set, unset }), { to: 'debug' })
        return next(e)
      })
    } }],
  }, async ($, on) => {
    const w = boot(on, { env: { CREW_SCOPE: 'probe' } })
    await start($)
    expect(report(w)).toEqual({ set: 'probe', unset: true })
  })

  test('racing N times: each miss bumps the version, the retry then lands', {
    plugins: [{ name: 'probe', register(on) {
      on('session.start', async ($, e, next) => {
        await $.store.set('k', 0)
        const tries: any[] = []
        for (let i = 0; i < 4; i++) {
          const v: any = await $.store.get('k', { isVersioned: true })
          const r: any = await $.store.set('k', i + 1, { ifVersion: v.version })
          tries.push({ read: v.version, isSet: r.isSet })
          if (r.isSet) break
        }
        await $.ui.log('@@' + JSON.stringify(tries), { to: 'debug' })
        return next(e)
      })
    } }],
  }, async ($, on) => {
    const w = boot(on, { racing: 2 })
    await start($)
    const t = report(w)
    expect(t.map((x: any) => x.isSet)).toEqual([false, false, true])
    expect(new Set(t.map((x: any) => x.read)).size).toBe(3)
    expect(w.racing).toBe(0)
  })

  test('sendFails answers not delivered and still records the attempt', {
    plugins: [{ name: 'probe', register(on) {
      on('session.start', async ($, e, next) => {
        const bad = await $.session.send({ to: 'uds:/dead.sock', text: 'x' } as any)
        const good = await $.session.send({ to: 'uds:/live.sock', text: 'y' } as any)
        await $.ui.log('@@' + JSON.stringify({ bad, good }), { to: 'debug' })
        return next(e)
      })
    } }],
  }, async ($, on) => {
    const w = boot(on, { sendFails: to => to.includes('dead') })
    await start($)
    expect(report(w)).toEqual({ bad: { isDelivered: false, reason: 'unreachable' }, good: { isDelivered: true } })
    expect(w.sent.map(s => s.to)).toEqual(['uds:/dead.sock', 'uds:/live.sock'])
  })

  test('unmatched records argv with no answer; the session id follows sessionId', {
    plugins: [{ name: 'probe', register(on) {
      on('session.start', async ($, e, next) => {
        await $.process.run(['known'])
        await $.process.run(['mystery', '-x'])
        const env = await $.process.hookEnv()
        await $.ui.log('@@' + JSON.stringify(env), { to: 'debug' })
        return next(e)
      })
    } }],
  }, async ($, on) => {
    const w = boot(on, { sessionId: 'zed' })
    w.answers.set('known', { code: 0, stdout: '', stderr: '' })
    await start($)
    expect(w.unmatched.slice(0, 1)).toEqual([['mystery', '-x']])
    expect(report(w).CLAUDE_CODE_SESSION_ID).toBe('zed')
  })

  test('report throws with the captured logs when no probe line was logged', async () => {
    expect(() => report({ logs: ['a'] } as any)).toThrow('"a"')
  })
})

describe('port', () => {
  test('port and the engine hooks agree on a store conflict', {
    plugins: [{ name: 'probe', register(on) {
      on('session.start', async ($, e, next) => {
        await $.store.set('k', 1)
        const v: any = await $.store.get('k', { isVersioned: true })
        const miss = await $.store.set('k', 2, { ifVersion: v.version })
        await $.ui.log('@@' + JSON.stringify({ v, miss }), { to: 'debug' })
        return next(e)
      })
    } }],
  }, async ($, on) => {
    const w = boot(on, { racing: k => k === 'k' })
    await start($)
    const engineSide = report(w)
    const w2 = world({ racing: k => k === 'k' })
    const p = port(w2)
    await p.store.set('k', 1)
    const v = await p.store.get('k', { isVersioned: true })
    const miss = await p.store.set('k', 2, { ifVersion: v.version })
    expect(v).toEqual(engineSide.v)
    expect(miss).toEqual(engineSide.miss)
    expect(miss.isSet).toBe(false)
    w2.storeLockFails = 1
    await expect(p.store.set('k', 3, { ifVersion: 0 })).rejects.toThrow('refused')
  })
})

// The mod wired through the engine: the world of crew-world plus recorders for the registrations.
const CONF = '/home/u/.config/claude-crew/crew.toml'
const TWO = `[defaults]
roots = ["/work"]
command = ["/usr/bin/claude"]
[scope.infra]
cwd = "/work/infra"
brief = "B-infra"
autostart = true
[scope.notes]
cwd = "/work/web"
brief = "B-notes"
`
const wire = (on: any, conf: string | null = TWO, env: Record<string, string> = {}) => {
  const w = setup({ env })
  w.stats!.set('/usr/bin/claude', { kind: 'file' })
  if (conf !== null) w.files.set(CONF, conf)
  engine(on, w)
  const reg = { commands: [] as any[], tools: [] as any[], gate: null as Promise<void> | null, rejectTool: null as string | null, order: [] as string[] }
  on('command.register', (_$: any, e: any) => (reg.commands.push(e), { value: { command: e.name } }))
  on('session.end', (_$: any, e: any) => ({ sessionId: w.sessionId, reason: e.reason }))
  on('fs.stat', (_$: any, e: any) => {
    const s = w.stats?.get(e.path)
    return s === undefined
      ? { deny: `stat ${e.path} failed: ENOENT` }
      : { value: { kind: s.kind, size: 0, mtimeMs: 0, isLink: false, ...(e.resolve ? { realPath: s.realPath ?? e.path } : {}) } }
  })
  on('tool.register', async (_$: any, e: any) => {
    reg.tools.push(e)
    if (reg.gate) await reg.gate // a slow registration: it resolves when the test says so
    reg.order.push(`registered:${e.name}`)
    if (reg.rejectTool === e.name) return { deny: `refused ${e.name}` }
    return { value: { tool: e.name } }
  })
  cur = w
  resetStarted()
  return { w, reg }
}
let cur: any // the world of the running test: the person's /crew runs on a bare port over it (a test $ is a plugin origin)
const crew = async (_$: any, args: string): Promise<string> => (await commandHook(port(cur), { args, origin: { kind: 'composer' } })).text
const call = ($: any, tool: string, input: Record<string, unknown> = {}): Promise<any> => $.tool.call({ tool: `mcp__crew__${tool}`, ...input } as any)

describe('wiring', () => {
  test('session.start registers the command and the three tools', async ($, on) => {
    const { reg } = wire(on)
    await start($)
    expect(reg.commands.map((c) => c.name)).toEqual(['crew'])
    expect(reg.tools.map((t) => t.name)).toEqual(['crew_spawn', 'crew_close', 'crew_list'])
    expect(reg.tools.find((t) => t.name === 'crew_list').isReadOnly).toBe(true)
  })

  test('up, the launched session claims and submits the brief, ls, down', async ($, on) => {
    const { w } = wire(on)
    await start($) // hand-started session pid 1000: takes the lead
    const up = await crew($, 'up infra')
    expect(up, JSON.stringify(w.execs)).toContain('infra')
    const launch = w.execs.find((a) => a[0] === 'kitty' && a[2] === 'launch')!
    expect(launch, up + JSON.stringify(w.execs)).toBeDefined()
    expect(launch.join(' ')).toContain('CREW_SCOPE=infra')
    expect(entryOf(w, 'infra')).toMatchObject({ state: 'pending', brief: 'B-infra' })
    // the launched session: its own pid, session file and env
    w.hookEnv = { CLAUDE_PID: '2000', CLAUDE_CODE_SESSION_ID: 's2' }
    w.sessionId = 's2'
    w.env.CREW_SCOPE = 'infra'
    w.env.CREW_NONCE = launch.find((t) => t.startsWith('CREW_NONCE='))!.slice(11)
    expect(w.env.CREW_NONCE).toMatch(/^[0-9a-f]{32}$/)
    expect(entryOf(w, 'infra')?.nonce).toBe(w.env.CREW_NONCE)
    w.cwd = '/work/infra'
    w.files.set('/home/u/.claude/sessions/2000.json', JSON.stringify({ procStart: '2000', messagingSocketPath: '/run/2000.sock' }))
    await start($)
    expect(entryOf(w, 'infra')).toMatchObject({ state: 'live', brief: '', owner: { pid: 2000, address: 'uds:/run/2000.sock' } })
    expect(w.submitted.map((t: string) => t.split('\n\n')[0])).toEqual(['B-infra'])
    // back in the first session
    w.hookEnv = { CLAUDE_PID: '1000', CLAUDE_CODE_SESSION_ID: 's1' }
    w.sessionId = 's1'
    delete w.env.CREW_SCOPE
    expect(await crew($, 'ls')).toContain('infra | live | kitty')
    const down = await crew($, 'down infra')
    expect(down).toContain('close requested for infra')
    expect(w.sent.at(-1)).toMatchObject({ to: 'uds:/run/2000.sock' })
    expect(w.sent.at(-1)!.text).toContain('[crew] close requested')
  })

  test('a missing config file means defaults', async ($, on) => {
    wire(on, null)
    await start($)
    expect(await crew($, 'ls')).not.toContain('errors')
  })

  test('a malformed config: ls points to doctor, doctor lists the error', async ($, on) => {
    wire(on, '[scope.infra\n')
    await start($)
    expect(await crew($, 'ls')).toBe('crew.toml has errors, run /crew doctor')
    const d = await crew($, 'doctor')
    expect(d).toContain(`config: ${CONF} has errors:`)
    expect(d).toContain(`${CONF}:1:`)
  })

  test('CLAUDE_CREW_CONFIG and XDG_CONFIG_HOME pick the path', async ($, on) => {
    const { w } = wire(on, null, { XDG_CONFIG_HOME: '/xdg' })
    w.files.set('/xdg/claude-crew/crew.toml', TWO)
    w.files.set('/elsewhere.toml', '[scope.infra\n')
    await start($)
    expect(await crew($, 'ls')).not.toContain('errors')
    w.env.CLAUDE_CREW_CONFIG = '/elsewhere.toml'
    expect(await crew($, 'ls')).toBe('crew.toml has errors, run /crew doctor')
  })

  test('a config edited between two commands is picked up', async ($, on) => {
    const { w } = wire(on, '[scope.infra\n')
    await start($)
    expect(await crew($, 'ls')).toContain('has errors')
    w.files.set(CONF, TWO)
    expect(await crew($, 'ls')).not.toContain('has errors')
  })

  test('tool.run: crew_list answers, crew_spawn from a non-lead is an error', async ($, on) => {
    const { w } = wire(on)
    await start($)
    putLead(w, { pid: 1000, procStart: 'file:1000', sessionId: 's1', address: '' }) // pid 1000 is the lead
    const ok = await call($, 'crew_list')
    expect(String(ok.result)).toContain('"active":0')
    // another process, not the lead
    w.hookEnv = { CLAUDE_PID: '3000', CLAUDE_CODE_SESSION_ID: 's3' }
    w.sessionId = 's3'
    w.files.set('/home/u/.claude/sessions/3000.json', JSON.stringify({ procStart: '3000' }))
    const bad = await call($, 'crew_spawn', { scope: 'x-a', cwd: '/work/x', brief: 'go' })
    expect(bad.deny ?? bad.result).toMatch(/crew: .*lead/)
    expect(w.execs.some((a) => a[0] === 'kitty' && a[2] === 'launch')).toBe(false)
  })

  test('session.end after start removes the entry', async ($, on) => {
    const { w } = wire(on)
    await start($)
    w.hookEnv = { CLAUDE_PID: '2000', CLAUDE_CODE_SESSION_ID: 's2' }
    w.sessionId = 's2'
    w.env.CREW_SCOPE = 'infra'
    w.env.CREW_NONCE = 'c'.repeat(32)
    w.cwd = '/work/infra'
    w.files.set('/home/u/.claude/sessions/2000.json', JSON.stringify({ procStart: '2000' }))
    w.store.set(KEY.entry('infra'), { version: ++w.versions, value: { scope: 'infra', kind: 'durable', state: 'pending', spawnedBy: 'user', cwd: '/work/infra', group: 'infra', backend: 'kitty', brief: '', nonce: 'c'.repeat(32), trustWait: false, pendingSince: 0 } })
    await start($)
    expect(entryOf(w, 'infra')?.state).toBe('live')
    await $.session.end({ reason: 'prompt_input_exit' } as any)
    expect(entryOf(w, 'infra')).toBeUndefined()
  })
})

describe('startup order', () => {
  const NONCE = 'c'.repeat(32)
  // A launched session of scope infra: its entry is pending, the start claims it and submits the brief.
  const launched = (w: any) => {
    w.hookEnv = { CLAUDE_PID: '2000', CLAUDE_CODE_SESSION_ID: 's2' }
    w.sessionId = 's2'
    w.env.CREW_SCOPE = 'infra'
    w.env.CREW_NONCE = NONCE
    w.cwd = '/work/infra'
    w.files.set('/home/u/.claude/sessions/2000.json', JSON.stringify({ procStart: '2000' }))
    w.store.set(KEY.entry('infra'), { version: ++w.versions, value: { scope: 'infra', kind: 'durable', state: 'pending', spawnedBy: 'user', cwd: '/work/infra', group: 'infra', backend: 'kitty', brief: 'B-infra', nonce: NONCE, trustWait: false, pendingSince: 0 } })
  }
  const tick = async (w: any) => { for (let i = 0; i < 100 && entryOf(w, 'infra')?.state !== 'live'; i++) await new Promise((r) => setTimeout(r, 10)); await new Promise((r) => setTimeout(r, 30)) }

  test('the claim and the brief land before any slow registration resolves, all four started at once', async ($, on) => {
    const { w, reg } = wire(on)
    launched(w)
    let release!: () => void
    reg.gate = new Promise<void>((r) => (release = r))
    const started = start($)
    await tick(w)
    expect(entryOf(w, 'infra')).toMatchObject({ state: 'live' })
    expect(w.submitted.map((t: string) => t.split('\n\n')[0])).toEqual(['B-infra'])
    expect(reg.order.filter((x) => x.startsWith('registered:'))).toEqual([])
    expect(reg.commands.map((c) => c.name)).toEqual(['crew']) // the command registration is already in
    expect(reg.tools.map((t) => t.name)).toEqual(['crew_spawn', 'crew_close', 'crew_list']) // all started while none resolved
    release()
    await started
    expect(reg.order).toHaveLength(3)
  })

  test('a rejected registration is logged and leaves the claim alone', async ($, on) => {
    const { w, reg } = wire(on)
    launched(w)
    reg.rejectTool = 'crew_close'
    await start($)
    expect(entryOf(w, 'infra')).toMatchObject({ state: 'live' })
    expect(w.submitted.map((t: string) => t.split('\n\n')[0])).toEqual(['B-infra'])
    await new Promise((r) => setTimeout(r, 20)) // registrations are no longer awaited by session.start
    expect(w.logs.some((l) => l.includes('crew: tool crew_close not registered'))).toBe(true)
    expect(reg.order).toContain('registered:crew_list')
  })
})

describe('command origin gate', () => {
  const REFUSED = '/crew runs only when you type it; sessions use the crew_* tools'
  const untouched = () => new Proxy({}, { get: (_t, k) => { throw new Error(`touched $.${String(k)}`) } })

  test('the allowed set is composer and bridge', () => {
    expect([...USER_ORIGINS].sort()).toEqual(['bridge', 'composer'])
  })

  test('composer and bridge run the command', async () => {
    for (const kind of ['composer', 'bridge']) {
      const w = setup()
      w.files.set(CONF, TWO)
      const r = await commandHook(port(w), { args: 'ls', origin: { kind } })
      expect(r.text, kind).toBe('no crew sessions')
    }
  })

  test('peer, plugin, scheduled-trigger, sdk and a missing origin are refused without any $ access', async () => {
    for (const origin of [{ kind: 'peer' }, { kind: 'plugin', name: 'x' }, { kind: 'scheduled-trigger' }, { kind: 'sdk' }, { kind: 'peer-send-message' }, {}, undefined]) {
      const r = await commandHook(untouched(), { args: 'up infra', origin })
      expect(r.text).toBe(REFUSED)
    }
  })
})
