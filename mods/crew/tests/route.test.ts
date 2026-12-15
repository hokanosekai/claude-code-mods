import { describe, expect, test } from 'claude-code/testing'

import { ownerOf, resetStarted } from '../hooks/lifecycle'
import { checkHeader, normAddr, mayReach, onSend, pairCheck, resolveTarget, wakeDecision, type Sender } from '../hooks/route'
import { cfg, entryOf, live, ME, NOW, pending, put, putLead, setup } from './crew-world'
import { port } from './harness'

const c = cfg({
  scopes: {
    ...cfg().scopes,
    'infra-a': { ...cfg().scopes.infra, name: 'infra-a', acceptFrom: ['lead', 'web'], wake: 'ask' },
    open: { ...cfg().scopes.infra, name: 'open', acceptFrom: ['*'] },
    glob: { ...cfg().scopes.infra, name: 'glob', acceptFrom: ['infra-*'] },
    quiet: { ...cfg().scopes.infra, name: 'quiet', acceptFrom: [] },
  },
})
const lead = { owner: { ...ME, address: 'uds:/run/lead.sock' }, since: 0 }
const from = (scope: string | null, isLead = false): Sender => ({ owner: ME, scope, isLead })

describe('resolveTarget', () => {
  test('lead alias', () => {
    expect(resolveTarget('lead', [], lead, c)).toEqual({ kind: 'live', scope: 'lead', address: 'uds:/run/lead.sock' })
    expect(resolveTarget('lead', [], undefined, c)).toEqual({ kind: 'foreign' })
    expect(resolveTarget('lead', [], { ...lead, owner: { ...ME, address: '' } }, c)).toEqual({ kind: 'unaddressable', scope: 'lead' })
  })
  test('live, pending, stopped', () => {
    expect(resolveTarget('infra', [live('infra', 2000)], undefined, c)).toEqual({ kind: 'live', scope: 'infra', address: 'uds:/run/2000.sock' })
    expect(resolveTarget('infra', [pending('infra')], undefined, c)).toEqual({ kind: 'pending', scope: 'infra' })
    expect(resolveTarget('infra', [], undefined, c)).toEqual({ kind: 'stopped', scope: 'infra' })
  })
  test('ephemeral only with an entry', () => {
    expect(resolveTarget('x-a', [live('x-a', 3000, { kind: 'ephemeral' })], undefined, c)).toMatchObject({ kind: 'live' })
    expect(resolveTarget('x-a', [], undefined, c)).toEqual({ kind: 'foreign' })
  })
  test('foreign and stale names pass through', () => {
    for (const n of ['cp-worker', 'planner', 'a1b2c3', 'uds:/x', '']) expect(resolveTarget(n, [live('infra', 2000)], lead, c)).toEqual({ kind: 'foreign' })
  })
  test('live entry without an address is unaddressable, not foreign', () => {
    const e = live('infra', 2000)
    e.owner!.address = ''
    expect(resolveTarget('infra', [e], undefined, c)).toEqual({ kind: 'unaddressable', scope: 'infra' })
  })
})

describe('mayReach', () => {
  test('lead is always reachable', () => {
    expect(mayReach(from('infra'), 'lead', c)).toBe(true)
    expect(mayReach(from(null), 'lead', c)).toBe(true)
  })
  test('accept_from by lead, scope, star, glob, nobody', () => {
    expect(mayReach(from(null, true), 'infra-a', c)).toBe(true)
    expect(mayReach(from('web'), 'infra-a', c)).toBe(true)
    expect(mayReach(from('tools'), 'infra-a', c)).toContain('does not accept')
    expect(mayReach(from('tools'), 'open', c)).toBe(true)
    expect(mayReach(from('infra-b'), 'glob', c)).toBe(true)
    expect(mayReach(from('web'), 'glob', c)).toContain('does not accept')
    expect(mayReach(from('infra'), 'glob', c)).toContain('does not accept')
    expect(mayReach(from(null, true), 'quiet', c)).toContain('nobody')
  })
  test('a scope that is also the lead matches both', () => {
    expect(mayReach(from('infra', true), 'infra-a', c)).toBe(true)
  })
  test('hand-started non-lead sender matches only *', () => {
    expect(mayReach(from(null), 'open', c)).toBe(true)
    expect(mayReach(from(null), 'infra-a', c)).toContain('user-session')
    expect(mayReach(from(null), 'infra', c)).toContain('user-session')
  })
  test('ephemeral accepts the lead only', () => {
    expect(mayReach(from(null, true), 'x-a', c)).toBe(true)
    expect(mayReach(from('web'), 'x-a', c)).toContain('does not accept')
  })
})

describe('wakeDecision', () => {
  const auto = { ...c.scopes.infra, wake: 'auto' as const }
  test('ask scope never wakes', () => expect(wakeDecision({ ...auto, wake: 'ask' }, 0, c)).toBe('ask'))
  test('auto wakes under the limit, rate-limits at it', () => {
    expect(wakeDecision(auto, 0, c)).toBe('wake')
    expect(wakeDecision(auto, 2, c)).toBe('wake')
    expect(wakeDecision(auto, 3, c)).toBe('rate-limited')
  })
  test('limit 0 never wakes', () => expect(wakeDecision(auto, 0, { ...c, maxWakesPerMin: 0 })).toBe('rate-limited'))
})

describe('pairCheck', () => {
  const H = 3_600_000
  test('counts up to the limit then refuses', () => {
    let s: number[] = []
    for (let i = 0; i < 3; i++) {
      const r = pairCheck(s, 1000 + i, 3)
      expect(r.ok).toBe(true)
      if (r.ok) s = r.next
    }
    expect(pairCheck(s, 1010, 3)).toEqual({ ok: false })
  })
  test('sliding window edges', () => {
    expect(pairCheck([0, 1], H - 1, 2)).toEqual({ ok: false })
    expect(pairCheck([0, 1], H, 2)).toEqual({ ok: true, next: [1, H] })
    expect(pairCheck([0, 1], H + 1, 2)).toEqual({ ok: true, next: [H + 1] })
  })
})

describe('checkHeader', () => {
  test('valid', () => {
    expect(checkHeader('[crew:ASK]\nwhat?')).toEqual({ ok: true, type: 'ASK' })
    expect(checkHeader('[crew:ANSWER re=12]\nyes')).toEqual({ ok: true, type: 'ANSWER' })
    expect(checkHeader('  [crew:DONE] ok')).toEqual({ ok: true, type: 'DONE' })
    for (const t of ['INFO', 'BLOCKED', 'HANDOFF', 'VERDICT']) expect(checkHeader(`[crew:${t}]`)).toEqual({ ok: true, type: t })
  })
  test('invalid', () => {
    expect(checkHeader('hello')).toMatchObject({ ok: false })
    expect(checkHeader('[crew:ask]')).toMatchObject({ ok: false, reason: expect.stringContaining('unknown type') })
    expect(checkHeader('[crew:CHAT]')).toMatchObject({ ok: false })
    expect(checkHeader('[crew:ASK re=]')).toMatchObject({ ok: false })
    expect(checkHeader('text\n[crew:ASK]')).toMatchObject({ ok: false })
    expect(checkHeader('')).toMatchObject({ ok: false })
  })
})

describe('onSend', () => {
  const OTHER = { pid: 5000, procStart: '', sessionId: 's5', address: 'uds:/run/lead.sock' }
  const scopeOf = (name: string, over: object = {}) => ({ ...cfg().scopes.infra, name, cwd: `/work/${name}`, acceptFrom: ['lead', 'web'], wake: 'auto' as const, ...over })
  const conf = (over: Partial<ReturnType<typeof cfg>> = {}) =>
    cfg({ scopes: { infra: scopeOf('infra'), web: scopeOf('web'), tools: scopeOf('tools'), quiet: scopeOf('quiet', { wake: 'ask' }) }, protocolCheck: 'off', ...over })
  const ev = (to: string, text = 'hi', origin: any = { kind: 'model' }) => ({ to, text, origin })
  const call = async (w: any, e: any, c: ReturnType<typeof cfg> | null = conf()) => {
    const seen: any[] = []
    const r = await onSend(port(w), e, async (x: any) => (seen.push(x), { isDelivered: true }), { cfg: c, now: NOW })
    return { r: r as any, seen }
  }
  const asLead = (w: any) => putLead(w, ME)
  const asWeb = (w: any) => (put(w, live('web', 1000, { owner: ME })), putLead(w, OTHER))

  test('foreign names, plugin origins and a missing config pass through untouched', async () => {
    const w = setup()
    asLead(w)
    const e = ev('cp-worker')
    expect((await call(w, e)).seen).toEqual([e])
    const p = ev('infra', 'x', { kind: 'plugin', name: 'other' })
    expect((await call(w, p)).seen).toEqual([p])
    const f = ev('infra')
    expect((await call(w, f, null)).seen).toEqual([f])
  })
  test('a live scope is readdressed to its socket, the text kept', async () => {
    const w = setup()
    asLead(w)
    put(w, live('infra', 2000))
    const { seen, r } = await call(w, ev('infra', 'go'))
    expect(seen).toEqual([{ to: 'uds:/run/2000.sock', text: 'go', origin: { kind: 'model' } }])
    expect(r).toEqual({ isDelivered: true })
  })
  test('lead alias reaches the lead from a scope', async () => {
    const w = setup()
    asWeb(w)
    expect((await call(w, ev('lead'))).seen[0].to).toBe('uds:/run/lead.sock')
  })
  test('accept_from refusal', async () => {
    const w = setup()
    put(w, live('tools', 2000))
    put(w, live('infra', 1000, { owner: ME }))
    putLead(w, OTHER)
    const { r, seen } = await call(w, ev('tools'))
    expect(r).toMatchObject({ isDelivered: false, reason: expect.stringContaining('does not accept') })
    expect(seen).toEqual([])
  })
  test('pending target is refused with a resend hint', async () => {
    const w = setup()
    asLead(w)
    put(w, pending('infra'))
    expect((await call(w, ev('infra'))).r).toEqual({ isDelivered: false, reason: 'infra is starting, resend in ~20 s' })
  })
  test('stopped auto scope: reserve, launch, count, refuse', async () => {
    const w = setup()
    asLead(w)
    const { r, seen } = await call(w, ev('infra'))
    expect(r).toEqual({ isDelivered: false, reason: 'infra is starting, resend in ~20 s' })
    expect(seen).toEqual([])
    expect(w.execs.some((a) => a[0] === 'kitty' && a[2] === 'launch')).toBe(true)
    expect(entryOf(w, 'infra')).toMatchObject({ state: 'pending', spawnedBy: 'user' })
    expect(w.store.get('crew/wakes')?.value).toEqual([NOW])
    // the reservation now stands: the resend sees a pending scope and launches nothing more
    const launches = w.execs.filter((a) => a[2] === 'launch').length
    expect((await call(w, ev('infra'))).r.reason).toContain('resend')
    expect(w.execs.filter((a) => a[2] === 'launch').length).toBe(launches)
  })
  test('the waking scope is recorded as spawner', async () => {
    const w = setup()
    put(w, live('web', 1000, { owner: ME }))
    putLead(w, OTHER)
    await call(w, ev('infra'), conf({ scopes: { ...conf().scopes, infra: scopeOf('infra', { acceptFrom: ['web'] }) } }))
    expect(entryOf(w, 'infra')).toMatchObject({ spawnedBy: 'web', spawner: { pid: 1000, procStart: 'file:1000' } })
  })
  test('stopped ask scope asks the person', async () => {
    const w = setup()
    asLead(w)
    expect((await call(w, ev('quiet'))).r.reason).toBe('ask the person to start quiet (/crew up quiet)')
    expect(w.execs.some((a) => a[2] === 'launch')).toBe(false)
  })
  test('wake rate limit', async () => {
    const w = setup()
    asLead(w)
    const c = conf({ maxWakesPerMin: 1 })
    await call(w, ev('infra'), c)
    const r = (await call(w, ev('web'), c)).r
    expect(r.reason).toContain('1 wakes per minute')
    expect(entryOf(w, 'web')).toBeUndefined()
  })
  test('a wake in an untrusted folder answers spawn message', async () => {
    const w = setup()
    asLead(w)
    const r = (await call(w, ev('tools'))).r
    expect(r.reason).toContain('open claude once in /work/tools first')
    expect(entryOf(w, 'tools')).toBeUndefined()
  })
  test('pair over the limit: refused, lead told once', async () => {
    const w = setup()
    asWeb(w)
    put(w, live('infra', 2000))
    const c = conf({ pairLimit: 2 })
    expect((await call(w, ev('infra'), c)).seen.length).toBe(1)
    expect((await call(w, ev('infra'), c)).seen.length).toBe(1)
    const third = await call(w, ev('infra'), c)
    expect(third.seen).toEqual([])
    expect(third.r.reason).toContain('web -> infra is paused')
    expect(w.sent.filter((s) => s.to === 'uds:/run/lead.sock')).toHaveLength(1)
    await call(w, ev('infra'), c)
    expect(w.sent.filter((s) => s.to === 'uds:/run/lead.sock')).toHaveLength(1)
    // another pair is not affected
    put(w, live('tools', 2001))
    put(w, live('infra', 2000, { owner: { pid: 2000, procStart: '', sessionId: 's', address: 'uds:/run/2000.sock' } }))
    expect((await call(w, ev('lead'), c)).seen.length).toBe(1)
  })
  test('pair window slides', async () => {
    const w = setup()
    asWeb(w)
    put(w, live('infra', 2000))
    const c = conf({ pairLimit: 1 })
    expect((await call(w, ev('infra'), c)).seen.length).toBe(1)
    expect((await call(w, ev('infra'), c)).seen.length).toBe(0)
    w.now += 3_600_001
    const later = await onSend(port(w), ev('infra'), async (x: any) => x, { cfg: c, now: NOW + 3_600_001 })
    expect((later as any).to).toBe('uds:/run/2000.sock')
  })
  test('protocol check: strict refuses, warn logs, off ignores', async () => {
    const w = setup()
    asLead(w)
    put(w, live('infra', 2000))
    const strict = await call(w, ev('infra', 'no header'), conf({ protocolCheck: 'strict' }))
    expect(strict.r.reason).toContain('crew protocol')
    expect(strict.seen).toEqual([])
    expect((await call(w, ev('infra', '[crew:ASK]\nok'), conf({ protocolCheck: 'strict' }))).seen.length).toBe(1)
    expect((await call(w, ev('infra', 'no header'), conf({ protocolCheck: 'warn' }))).seen.length).toBe(1)
    expect(w.logs.some((l) => l.includes('without a protocol header'))).toBe(true)
  })
  test('a hand-started non-lead session reaches only * scopes', async () => {
    const w = setup()
    put(w, live('infra', 2000))
    expect((await call(w, ev('infra'))).r.reason).toContain('user-session')
  })
})

describe('onSend hardening', () => {
  const scopeOf = (name: string, over: object = {}) => ({ ...cfg().scopes.infra, name, cwd: `/work/${name}`, acceptFrom: ['lead'], wake: 'auto' as const, ...over })
  const conf = (over: Partial<ReturnType<typeof cfg>> = {}) => cfg({ scopes: { infra: scopeOf('infra'), web: scopeOf('web') }, protocolCheck: 'off', ...over })
  const ev = (to: string, text = 'hi') => ({ to, text, origin: { kind: 'model' } })
  const OTHER = { pid: 5000, procStart: '', sessionId: 's5', address: 'uds:/run/lead.sock' }
  const asWeb = (w: any) => (put(w, live('web', 1000, { owner: ME })), putLead(w, OTHER))
  const send = async ($: any, e: any, c = conf()) => {
    const seen: any[] = []
    const r = (await onSend($, e, async (x: any) => (seen.push(x), { isDelivered: true }), { cfg: c, now: NOW })) as any
    return { r, seen }
  }

  test('a raw socket address cannot bypass accept_from', async () => {
    const w = setup()
    asWeb(w)
    put(w, live('infra', 2000))
    const r = await send(port(w), ev('uds:/run/2000.sock'))
    expect(r.r.reason).toContain('does not accept')
    expect(r.seen).toEqual([])
  })
  test('the session id and a differently spelled name are the same scope', async () => {
    const w = setup()
    asWeb(w)
    put(w, live('infra', 2000))
    expect((await send(port(w), ev('s2000'))).r.reason).toContain('does not accept')
    expect((await send(port(w), ev('  INFRA '))).r.reason).toContain('does not accept')
    expect((await send(port(w), ev('LEAD'))).seen[0].to).toBe('uds:/run/lead.sock')
    expect((await send(port(w), ev('uds:/run/lead.sock'))).seen[0].to).toBe('uds:/run/lead.sock')
  })
  test('a raw address of a permitted sender still goes through, and an unknown address passes', async () => {
    const w = setup()
    putLead(w, ME)
    put(w, live('infra', 2000))
    expect((await send(port(w), ev('uds:/run/2000.sock'))).seen[0].to).toBe('uds:/run/2000.sock')
    const stranger = ev('uds:/run/else.sock')
    expect((await send(port(w), stranger)).seen).toEqual([stranger])
  })
  test('an error after the target is a crew name refuses; a foreign target fails open', async () => {
    const w = setup()
    putLead(w, ME)
    const boom = () => Promise.reject(new Error('store down'))
    const $: any = { ...port(w), store: { get: boom, keys: boom, set: boom, delete: boom } }
    const crew = await send($, ev('infra'))
    expect(crew.r.isDelivered).toBe(false)
    expect(crew.r.reason).toContain('could not check')
    expect(crew.seen).toEqual([])
    expect((await send($, ev('uds:/run/x.sock'))).r.isDelivered).toBe(false)
    const foreign = ev('planner.v2')
    expect((await send($, foreign)).seen).toEqual([foreign])
    expect((await send($, ev('0b5c1c52-1a2b-4c3d-8e4f-0123456789ab'))).r.isDelivered).toBe(false)
  })
  test('a live scope without an address is refused', async () => {
    const w = setup()
    putLead(w, ME)
    const e = live('infra', 2000)
    e.owner!.address = ''
    put(w, e)
    expect((await send(port(w), ev('infra'))).r).toEqual({ isDelivered: false, reason: 'infra is live but not addressable' })
  })
  test('the pair counter fails closed when it cannot write', async () => {
    const w = setup()
    asWeb(w)
    put(w, live('infra', 2000, { owner: { pid: 2000, procStart: '', sessionId: 's', address: 'uds:/run/2000.sock' } }))
    const c = conf({ scopes: { infra: scopeOf('infra', { acceptFrom: ['web'] }), web: scopeOf('web') } })
    w.storeLockFails = 50
    const r = await send(port(w), ev('infra'), c)
    expect(r.seen).toEqual([])
    expect(r.r.reason).toContain('could not count web -> infra')
  })
  test('a message refused for its header is not counted', async () => {
    const w = setup()
    putLead(w, ME)
    put(w, live('infra', 2000))
    await send(port(w), ev('infra', 'no header'), conf({ protocolCheck: 'strict' }))
    expect([...w.store.keys()].filter((k) => k.startsWith('crew/pair/'))).toEqual([])
  })
  test('the sender identity is read once per process', async () => {
    resetStarted()
    const w = setup()
    w.files.delete('/home/u/.claude/sessions/1000.json')
    put(w, live('web', 1000, { owner: { ...ME, procStart: 'ps:T0' } }))
    putLead(w, OTHER)
    put(w, live('infra', 2000))
    const c = conf({ scopes: { infra: scopeOf('infra', { acceptFrom: ['web'] }), web: scopeOf('web') } })
    await send(port(w), ev('infra'), c)
    await send(port(w), ev('infra'), c)
    resetStarted()
    expect(w.execs.filter((a) => a[0] === 'ps' && a.includes('lstart=')).length).toBe(1)
  })
})

describe('onSend second review', () => {
  const scopeOf = (name: string, over: object = {}) => ({ ...cfg().scopes.infra, name, cwd: `/work/${name}`, acceptFrom: ['lead'], wake: 'auto' as const, ...over })
  const conf = (over: Partial<ReturnType<typeof cfg>> = {}) => cfg({ scopes: { infra: scopeOf('infra'), web: scopeOf('web', { acceptFrom: ['infra'] }) }, protocolCheck: 'off', ...over })
  const ev = (to: string, text = 'hi') => ({ to, text, origin: { kind: 'model' } })
  const OTHER = { pid: 5000, procStart: '', sessionId: 's5', address: 'uds:/run/lead.sock' }
  const send = async ($: any, e: any, c: any = conf(), cfgError?: string) => {
    const seen: any[] = []
    const r = (await onSend($, e, async (x: any) => (seen.push(x), { isDelivered: true }), { cfg: c, now: NOW, ...(cfgError ? { cfgError } : {}) })) as any
    return { r, seen }
  }

  test('normAddr', () => {
    expect(normAddr('UDS:/run//a/./b/../c.sock/')).toBe('uds:/run/a/c.sock')
    expect(normAddr(' plain ')).toBe('plain')
  })
  test('a lead that is also scope web: its address is web, so web accept_from applies', async () => {
    const w = setup()
    const owner = { pid: 3000, procStart: '', sessionId: 's3', address: 'uds:/run/3000.sock' }
    put(w, live('web', 3000, { owner }))
    putLead(w, owner)
    put(w, live('infra', 1000, { owner: ME }))
    // sender is infra, web accepts infra: allowed by scope rule, though lead would not accept it
    expect((await send(port(w), ev('uds:/run/3000.sock'))).seen[0].to).toBe('uds:/run/3000.sock')
    // a stranger scope hits web's accept_from through the address too
    const w2 = setup()
    put(w2, live('web', 3000, { owner }))
    putLead(w2, owner)
    put(w2, live('tools', 1000, { owner: ME }))
    const c = conf({ scopes: { ...conf().scopes, tools: scopeOf('tools') } })
    expect((await send(port(w2), ev('uds:/run/3000.sock'), c)).r.reason).toContain('web does not accept')
  })
  test('another spelling of a crew address is still that scope', async () => {
    const w = setup()
    putLead(w, OTHER)
    put(w, live('web', 2000))
    put(w, live('tools', 1000, { owner: ME }))
    const c = conf({ scopes: { ...conf().scopes, tools: scopeOf('tools') } })
    for (const to of ['UDS:/run/2000.sock', 'uds:/run//2000.sock', 'uds:/run/x/../2000.sock', 'uds:/run/2000.sock/'])
      expect((await send(port(w), ev(to), c)).r.reason).toContain('does not accept')
  })
  test('no config: crew names and registry addresses are refused with the error, others pass', async () => {
    const w = setup()
    putLead(w, OTHER)
    put(w, live('web', 2000))
    for (const to of ['lead', 'web', 'uds:/run/2000.sock', 'UDS:/run/lead.sock', 's2000']) {
      const r = await send(port(w), ev(to), null, 'crew.toml:3: boom')
      expect(r.r).toEqual({ isDelivered: false, reason: 'crew config invalid: crew.toml:3: boom' })
      expect(r.seen).toEqual([])
    }
    const other = ev('planner.v2')
    expect((await send(port(w), other, null)).seen).toEqual([other])
    const sock = ev('uds:/run/else.sock')
    expect((await send(port(w), sock, null)).seen).toEqual([sock])
  })
  test('the header is checked before a wake', async () => {
    const w = setup()
    put(w, live('web', 1000, { owner: ME }))
    putLead(w, OTHER)
    const c = conf({ protocolCheck: 'strict', scopes: { infra: scopeOf('infra', { acceptFrom: ['web'] }), web: scopeOf('web') } })
    const r = await send(port(w), ev('infra', 'no header'), c)
    expect(r.r.reason).toContain('crew protocol')
    expect(w.execs.some((a) => a[2] === 'launch')).toBe(false)
    expect(w.store.has('crew/wakes')).toBe(false)
  })
  test('a failed identity read is not cached', async () => {
    resetStarted()
    const w = setup()
    const bad: any = { ...port(w), process: { ...port(w).process, hookEnv: async () => ({}) } }
    await expect(ownerOf(bad)).rejects.toThrow()
    expect((await ownerOf(port(w))).pid).toBe(1000)
    resetStarted()
  })
})

describe('onSend every state, symlinked sockets', () => {
  const scopeOf = (name: string, over: object = {}) => ({ ...cfg().scopes.infra, name, cwd: `/work/${name}`, acceptFrom: ['lead'], wake: 'auto' as const, ...over })
  const c = () => cfg({ scopes: { infra: scopeOf('infra'), tools: scopeOf('tools') }, protocolCheck: 'off' })
  const ev = (to: string) => ({ to, text: 'hi', origin: { kind: 'model' } })
  const send = async (w: any, e: any) => {
    const seen: any[] = []
    const r = (await onSend(port(w), e, async (x: any) => (seen.push(x), { isDelivered: true }), { cfg: c(), now: NOW })) as any
    return { r, seen }
  }
  test('an entry that is not live is matched by session id and gets that scope\'s rules', async () => {
    const w = setup()
    putLead(w, { pid: 5000, procStart: '', sessionId: 's5', address: 'uds:/run/lead.sock' })
    put(w, live('tools', 1000, { owner: ME }))
    put(w, live('infra', 2000, { state: 'pending' }))
    const r = await send(w, ev('s2000'))
    expect(r.r.reason).toContain('does not accept')
  })
  test('a symlink to a crew socket is that scope, one stat only', async () => {
    const w = setup()
    putLead(w, { pid: 5000, procStart: '', sessionId: 's5', address: 'uds:/run/lead.sock' })
    put(w, live('tools', 1000, { owner: ME }))
    put(w, live('infra', 2000))
    w.stats!.set('/tmp/alias.sock', { kind: 'other', realPath: '/run/2000.sock' })
    expect((await send(w, ev('uds:/tmp/alias.sock'))).r.reason).toContain('does not accept')
  })
  test('an unresolvable or unknown uds path is foreign and passes', async () => {
    const w = setup()
    putLead(w, { pid: 5000, procStart: '', sessionId: 's5', address: 'uds:/run/lead.sock' })
    put(w, live('infra', 2000))
    const gone = ev('uds:/tmp/gone.sock')
    expect((await send(w, gone)).seen).toEqual([gone])
    w.stats!.set('/tmp/other.sock', { kind: 'other', realPath: '/run/other.sock' })
    const other = ev('uds:/tmp/other.sock')
    expect((await send(w, other)).seen).toEqual([other])
  })
})
