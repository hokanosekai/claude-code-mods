import { describe, expect, test } from 'claude-code/testing'

import { claim, countActive, isExpired, isMine, KEY, liveness, refresh, reserve, type Entry, type Owner, type ReserveReq } from '../hooks/registry'

const now = 1_000_000
const me: Owner = { pid: 10, procStart: '100', sessionId: 's1', address: 'uds:/a' }
const req: ReserveReq = { scope: 'infra', kind: 'durable', spawnedBy: 'user', cwd: '/x', group: 'g', backend: 'tmux', brief: 'do it', trustWait: false }
const pending = (since: number, trustWait = false): Entry => ({ ...req, trustWait, state: 'pending', pendingSince: since })
const live = (owner: Owner): Entry => ({ ...req, state: 'live', owner, pendingSince: now - 5000, startedAt: now - 4000 })

describe('KEY', () => {
  test('keys', () => {
    expect(KEY.entry('a')).toBe('crew/s/a')
    expect(KEY.lead).toBe('crew/lead')
    expect(KEY.prefix).toBe('crew/s/')
  })
})

describe('reserve', () => {
  test('undefined', () => {
    const r = reserve(undefined, req, now)
    expect(r.ok && r.entry).toMatchObject({ state: 'pending', pendingSince: now, brief: 'do it', trustWait: false })
  })
  test('pending fresh -> starting', () => {
    expect(reserve(pending(now - 1000), req, now)).toEqual({ ok: false, reason: 'starting' })
  })
  test('pending expired -> new', () => {
    const r = reserve(pending(now - 91_000), req, now)
    expect(r.ok && r.entry.pendingSince).toBe(now)
  })
  test('trustWait ttl', () => {
    expect(reserve(pending(now - 91_000, true), req, now)).toEqual({ ok: false, reason: 'starting' })
    expect(reserve(pending(now - 601_000, true), req, now).ok).toBe(true)
  })
  test('live', () => {
    expect(reserve(live(me), req, now)).toEqual({ ok: false, reason: 'live' })
  })
  test('trustWait from req', () => {
    const r = reserve(undefined, { ...req, trustWait: true }, now)
    expect(r.ok && r.entry.trustWait).toBe(true)
  })
})

describe('isExpired', () => {
  test('live never expires', () => expect(isExpired(live(me), now + 10 ** 9)).toBe(false))
  test('pending', () => {
    expect(isExpired(pending(now - 90_000), now)).toBe(false)
    expect(isExpired(pending(now - 90_001), now)).toBe(true)
  })
})

describe('claim', () => {
  test('not interactive', () => {
    expect(claim(pending(now), me, false, now)).toEqual({ ok: false, reason: 'not-interactive' })
  })
  test('pending -> live', () => {
    const r = claim(pending(now - 10), me, true, now)
    expect(r.ok && r.entry).toMatchObject({ state: 'live', owner: me, startedAt: now, brief: 'do it' })
  })
  test('taken', () => {
    expect(claim(live({ ...me, pid: 11 }), me, true, now)).toEqual({ ok: false, reason: 'taken' })
  })
  test('expired', () => {
    expect(claim(pending(now - 91_000), me, true, now)).toEqual({ ok: false, reason: 'no-pending' })
  })
  test('undefined', () => {
    expect(claim(undefined, me, true, now)).toEqual({ ok: false, reason: 'no-pending' })
  })
})

describe('claim edges', () => {
  test('live mine', () => expect(claim(live(me), me, true, now)).toEqual({ ok: false, reason: 'already-mine' }))
  test('trustWait pending at 91s', () => expect(claim(pending(now - 91_000, true), me, true, now).ok).toBe(true))
  test('trust boundary', () => {
    expect(isExpired(pending(now - 600_000, true), now)).toBe(false)
    expect(isExpired(pending(now - 600_001, true), now)).toBe(true)
  })
})

describe('isMine / refresh', () => {
  test('procStart differs', () => expect(isMine({ owner: { ...me, procStart: '101' } }, me)).toBe(false))
  test('session differs', () => expect(isMine({ owner: { ...me, sessionId: 'z', address: 'q' } }, me)).toBe(true))
  test('no owner', () => expect(isMine({}, me)).toBe(false))
  test('refresh after clear', () => {
    const e = live(me)
    const r = refresh(e, { ...me, sessionId: 's9', address: 'uds:/b' })
    expect(r.owner).toMatchObject({ pid: 10, sessionId: 's9', address: 'uds:/b' })
    expect(e.owner?.sessionId).toBe('s1')
  })
  test('refresh other', () => {
    const e = live({ ...me, pid: 11 })
    expect(refresh(e, { ...me, sessionId: 's9' })).toBe(e)
  })
})

describe('countActive', () => {
  test('pending + live + expired', () => {
    expect(countActive([pending(now), live(me), pending(now - 10 ** 6)])).toBe(3)
  })
})

describe('liveness', () => {
  test('cases', () => {
    expect(liveness(me, () => '100')).toBe('alive')
    expect(liveness(me, () => '999')).toBe('dead')
    expect(liveness(me, () => null)).toBe('dead')
    expect(liveness({ ...me, procStart: '' }, () => '999')).toBe('alive')
    expect(liveness({ ...me, procStart: '' }, () => null)).toBe('dead')
  })
})

describe('purity', () => {
  test('inputs not mutated', () => {
    const p = pending(now - 10)
    const snap = JSON.stringify(p)
    claim(p, me, true, now)
    reserve(p, req, now + 10 ** 6)
    refresh(p, me)
    expect(JSON.stringify(p)).toBe(snap)
    const l = live(me)
    const s2 = JSON.stringify(l)
    refresh(l, { ...me, sessionId: 'n' })
    expect(JSON.stringify(l)).toBe(s2)
  })
})
