import { describe, expect, test } from 'claude-code/testing'

import { checkHeader, mayReach, pairCheck, resolveTarget, wakeDecision, type Sender } from '../hooks/route'
import { cfg, live, ME, pending } from './crew-world'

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
    expect(resolveTarget('lead', [], { ...lead, owner: { ...ME, address: '' } }, c)).toEqual({ kind: 'foreign' })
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
  test('live entry without an address cannot be translated', () => {
    const e = live('infra', 2000)
    e.owner!.address = ''
    expect(resolveTarget('infra', [e], undefined, c)).toEqual({ kind: 'foreign' })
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
