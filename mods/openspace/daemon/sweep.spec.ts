import { describe, expect, test } from 'bun:test'

import type { WireEvent } from '../shared/wire'
import { emptyState, reduce, statusOf } from './reduce'
import { GONE_MS, isAlive, STALE_MS, sweep } from './sweep'

const start = (pid: number, at: number) => {
  const st = emptyState()
  reduce(st, { pid, sid: 's', epoch: 1, seq: 0, kind: 'session', cwdName: 'a' } as WireEvent, at)
  return st
}

describe('sweep', () => {
  test('a dead pid leaves at once', () => {
    const st = start(42, 0)
    const fx = sweep(st, 5000, 0, () => false)
    expect(st.sessions.size).toBe(0)
    expect(fx.removed).toEqual([42])
  })
  test('a live pid silent for 60 s turns stale, then leaves 10 min later', () => {
    const st = start(42, 0)
    let t = STALE_MS + 1
    sweep(st, t, t - 5000, () => true)
    expect(statusOf(st.sessions.get(42)!)).toBe('stale')
    t += GONE_MS + 1
    sweep(st, t, t - 5000, () => true)
    expect(st.sessions.size).toBe(0)
  })
  test('a late sweep (laptop asleep) only refreshes lastSeen', () => {
    const st = start(42, 0)
    const fx = sweep(st, 3_600_000, 0, () => false)
    expect(st.sessions.size).toBe(1)
    expect(st.sessions.get(42)!.lastSeen).toBe(3_600_000)
    expect(fx.removed).toEqual([])
  })
  test('isAlive is true for this process, false for an unused pid', () => {
    expect(isAlive(process.pid)).toBe(true)
    expect(isAlive(2 ** 22 + 12345)).toBe(false)
  })
})

describe('late sweep and stale', () => {
  test('a late sweep revives a stale session, then a normal sweep keeps it', () => {
    const st = start(42, 0)
    sweep(st, STALE_MS + 1, STALE_MS - 4000, () => true)
    expect(statusOf(st.sessions.get(42)!)).toBe('stale')
    const t = 3_600_000
    const fx = sweep(st, t, 0, () => true)
    expect(fx.changed.has(42)).toBe(true)
    sweep(st, t + 6000, t, () => true)
    expect(st.sessions.size).toBe(1)
    expect(statusOf(st.sessions.get(42)!)).toBe('idle')
  })
})
