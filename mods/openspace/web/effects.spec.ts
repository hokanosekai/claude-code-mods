import { describe, expect, test } from 'bun:test'

import { drawEffect, EFFECT_MS, Effects, LONG_TURN_MS } from './effects'
import { sv } from './fixtures'
import { Painter } from './sprites'

const S = (over = {}) => sv(1, 0, over)
const MIN = 60_000

describe('Effects', () => {
  test('a turn that ends sparkles over the avatar', () => {
    const e = new Effects()
    e.observe(S({ status: 'working' }), S({ status: 'idle' }), 1000)
    expect(e.of(1, 1000)).toEqual({ kind: 'sparkle', age: 0 })
    expect(e.of(1, 1000 + EFFECT_MS / 2)).toEqual({ kind: 'sparkle', age: 0.5 })
    expect(e.of(1, 1000 + EFFECT_MS)).toBeNull()
    expect(e.of(2, 1000)).toBeNull()
  })
  test('a turn this page saw start more than 10 minutes ago ends in confetti, a shorter one or one it did not see start in a sparkle', () => {
    const run = (startAt: number | null, endAt: number) => {
      const e = new Effects()
      if (startAt !== null) e.observe(S({ status: 'idle' }), S({ status: 'working' }), startAt)
      else e.observe(undefined, S({ status: 'working' }), 0)
      e.observe(S({ status: 'working' }), S({ status: 'idle' }), endAt)
      return e.of(1, endAt)!.kind
    }
    expect(run(1000, 1000 + LONG_TURN_MS)).toBe('confetti')
    expect(run(1000, 1000 + LONG_TURN_MS - 1)).toBe('sparkle')
    expect(run(null, 99 * MIN)).toBe('sparkle')
  })
  test('a permission wait in the middle of a turn does not restart its clock', () => {
    const e = new Effects()
    e.observe(S({ status: 'idle' }), S({ status: 'working' }), 0)
    e.observe(S({ status: 'working' }), S({ status: 'waiting_perm' }), 5 * MIN)
    e.observe(S({ status: 'waiting_perm' }), S({ status: 'working' }), 6 * MIN)
    e.observe(S({ status: 'working' }), S({ status: 'idle' }), 11 * MIN)
    expect(e.of(1, 11 * MIN)!.kind).toBe('confetti')
  })
  test('a new failure stamp puffs smoke, the same stamp, no stamp or a first sight do not', () => {
    const e = new Effects()
    e.observe(S({ status: 'working' }), S({ status: 'working', lastToolFailedAt: 7 }), 100)
    expect(e.of(1, 100)!.kind).toBe('smoke')
    const f = new Effects()
    f.observe(S({ lastToolFailedAt: 7 }), S({ lastToolFailedAt: 7 }), 100)
    f.observe(S(), S(), 100)
    f.observe(undefined, S({ lastToolFailedAt: 9 }), 100)
    expect(f.of(1, 100)).toBeNull()
    f.observe(S({ lastToolFailedAt: 7 }), S({ lastToolFailedAt: 8 }), 100)
    expect(f.of(1, 100)!.kind).toBe('smoke')
  })
  test('a turn end and a new failure stamp in one patch: one effect shows, the smoke', () => {
    const e = new Effects()
    e.observe(S({ status: 'working' }), S({ status: 'idle', lastToolFailedAt: 5 }), 50)
    expect(e.of(1, 50)).toEqual({ kind: 'smoke', age: 0 })
    const f = new Effects()
    f.observe(S({ status: 'working', lastToolFailedAt: 5 }), S({ status: 'idle', lastToolFailedAt: 5 }), 50)
    expect(f.of(1, 50)!.kind).toBe('sparkle')
  })
  test('only one effect per avatar: the latest replaces the one running', () => {
    const e = new Effects()
    e.observe(S({ status: 'working' }), S({ status: 'working', lastToolFailedAt: 1 }), 0)
    e.observe(S({ status: 'working' }), S({ status: 'idle' }), 300)
    expect(e.of(1, 300)).toEqual({ kind: 'sparkle', age: 0 })
    expect(e.of(1, 0)).toBeNull() // before its start: nothing
  })
  test('nothing for the other transitions', () => {
    const e = new Effects()
    for (const [a, b] of [['idle', 'working'], ['idle', 'waiting_perm'], ['waiting_perm', 'idle'], ['working', 'stale'], ['stale', 'idle'], ['idle', 'idle']] as const) e.observe(S({ status: a }), S({ status: b }), 0)
    expect(e.of(1, 0)).toBeNull()
  })
  test('prune and forget clear it', () => {
    const e = new Effects()
    e.observe(S({ status: 'working' }), S({ status: 'idle' }), 0)
    e.prune(EFFECT_MS - 1)
    expect(e.of(1, 0)).not.toBeNull()
    e.prune(EFFECT_MS)
    expect(e.of(1, 0)).toBeNull()
    e.observe(S({ status: 'working' }), S({ status: 'idle' }), 0)
    e.forget(1)
    expect(e.of(1, 0)).toBeNull()
  })
  test('forget clears the turn clock too: the next turn is timed from its own start', () => {
    const e = new Effects()
    e.observe(S({ status: 'idle' }), S({ status: 'working' }), 0)
    e.forget(1)
    e.observe(S({ status: 'working' }), S({ status: 'idle' }), LONG_TURN_MS + 1)
    expect(e.of(1, LONG_TURN_MS + 1)!.kind).toBe('sparkle')
  })
  test('prune with the pids still in the room drops the others, effect and turn clock', () => {
    const e = new Effects()
    e.observe(S({ status: 'working' }), S({ status: 'idle' }), 0)
    e.observe(sv(2, 1, { status: 'working' }), sv(2, 1, { status: 'idle' }), 0)
    e.observe(sv(3, 2, { status: 'idle' }), sv(3, 2, { status: 'working' }), 0)
    e.prune(1, new Set([2]))
    expect(e.of(1, 1)).toBeNull()
    expect(e.of(2, 1)).not.toBeNull()
    e.observe(sv(3, 2, { status: 'working' }), sv(3, 2, { status: 'idle' }), LONG_TURN_MS + 1)
    expect(e.of(3, LONG_TURN_MS + 1)!.kind).toBe('sparkle')
  })
})

describe('drawEffect', () => {
  const paint = (kind: 'sparkle' | 'smoke' | 'confetti', age: number) => {
    const p = new Painter(60, 60)
    drawEffect(p, kind, age, 30, 40)
    return p
  }
  const painted = (p: Painter) => { let n = 0; for (let i = 3; i < p.data.length; i += 4) if (p.data[i]! > 0) n++; return n }
  test('every effect paints something at the start and the middle, moves, and leaves the alpha at 1', () => {
    for (const kind of ['sparkle', 'smoke', 'confetti'] as const) {
      const a = paint(kind, 0.3), b = paint(kind, 0.6)
      expect(painted(a)).toBeGreaterThan(3)
      expect(painted(b)).toBeGreaterThan(3)
      expect(a.data).not.toEqual(b.data)
      const p = new Painter(60, 60)
      drawEffect(p, kind, 0.5, 30, 40)
      expect(p.alpha).toBe(1)
    }
  })
  test('they stay inside a 60 pixel square around their anchor for the whole life', () => {
    for (const kind of ['sparkle', 'smoke', 'confetti'] as const) for (let age = 0; age < 1; age += 0.05) {
      const p = paint(kind, age)
      for (let y = 0; y < 60; y++) for (const x of [0, 59]) expect(p.data[(y * 60 + x) * 4 + 3]).toBe(0)
    }
  })
})
