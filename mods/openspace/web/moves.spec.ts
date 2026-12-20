import { describe, expect, test } from 'bun:test'

import { BACK_MS, GAP_MS, HOLD_MS, Hysteresis } from './moves'

// feed `kind` every 100 ms from t0 to t1 and return the settled place at the end
const feed = (h: Hysteresis, kind: Parameters<Hysteresis['observe']>[0], t0: number, t1: number) => {
  let out = h.settled
  for (let t = t0; t <= t1; t += 100) out = h.observe(kind, t)
  return out
}

describe('Hysteresis', () => {
  test('the constants', () => {
    expect([HOLD_MS, BACK_MS, GAP_MS]).toEqual([2000, 5000, 4000])
  })
  test('one continuous call must hold for 2 s before the actor leaves the desk', () => {
    const h = new Hysteresis()
    expect(feed(h, 'read', 1000, 2900)).toBe('desk')
    expect(feed(h, 'read', 3000, 3000)).toBe('read')
  })
  test('desk tools and no tool never send the actor anywhere', () => {
    const h = new Hysteresis()
    expect(feed(h, 'desk', 0, 10_000)).toBe('desk')
    expect(feed(h, null, 10_100, 20_000)).toBe('desk')
  })
  test('back to the desk 5 s after the last tool of the settled kind', () => {
    const h = new Hysteresis()
    feed(h, 'web', 0, 2500)
    expect(h.settled).toBe('web')
    expect(feed(h, null, 2600, 7400)).toBe('web')
    expect(feed(h, null, 7500, 7500)).toBe('desk')
  })
  test('a desk tool in between does not count as the settled kind', () => {
    const h = new Hysteresis()
    feed(h, 'read', 0, 2500)
    expect(feed(h, 'desk', 2600, 7400)).toBe('read')
    expect(feed(h, 'desk', 7500, 7500)).toBe('desk')
  })
  test('short calls with model gaps: leaves once 2 s since the first call and 2 calls', () => {
    const h = new Hysteresis()
    // Read 0.5 s, gap 1.5 s, repeated
    expect(feed(h, 'read', 0, 400)).toBe('desk')
    expect(feed(h, null, 500, 1900)).toBe('desk')
    expect(feed(h, 'read', 2000, 2400)).toBe('read') // second call, 2 s since the first
  })
  test('a single short call does not leave, however long ago it started', () => {
    const h = new Hysteresis()
    feed(h, 'read', 0, 400)
    expect(feed(h, null, 500, 3900)).toBe('desk')
  })
  test('four short calls with 1.5 s gaps settle at the second', () => {
    const h = new Hysteresis()
    const at: number[] = []
    for (let i = 0; i < 4; i++) {
      const t0 = i * 2000
      feed(h, 'read', t0, t0 + 400)
      feed(h, null, t0 + 500, t0 + 1900)
      at.push(h.settled === 'read' ? 1 : 0)
    }
    expect(at).toEqual([0, 1, 1, 1])
  })
  test('a gap of 5 s resets the hold', () => {
    const h = new Hysteresis()
    feed(h, 'read', 0, 400)
    feed(h, null, 500, 5500) // over GAP_MS
    expect(feed(h, 'read', 5600, 6000)).toBe('desk')
    expect(feed(h, null, 6100, 7000)).toBe('desk')
    expect(feed(h, 'read', 7100, 7600)).toBe('read') // 2 calls, 2 s from the first at 5600... 7600 - 5600
  })
  test('another kind held for 2 s moves the actor straight to it', () => {
    const h = new Hysteresis()
    feed(h, 'read', 0, 2500)
    expect(feed(h, 'web', 2600, 4500)).toBe('read')
    expect(feed(h, 'web', 4600, 4700)).toBe('web')
  })
  test('returning to the settled kind during a switch cancels the switch', () => {
    const h = new Hysteresis()
    feed(h, 'read', 0, 2500)
    feed(h, 'web', 2600, 3600)
    feed(h, 'read', 3700, 3800)
    expect(feed(h, 'web', 3900, 5700)).toBe('read')
  })
  test('after going back, the old candidate does not settle again by itself', () => {
    const h = new Hysteresis()
    feed(h, 'read', 0, 2500)
    feed(h, null, 2600, 7600)
    expect(h.settled).toBe('desk')
    expect(feed(h, 'read', 7700, 7900)).toBe('desk')
  })
})
