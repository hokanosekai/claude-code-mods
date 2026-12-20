import { describe, expect, test } from 'bun:test'

import { BACK_MS, GAP_MS, HOLD_MS, Hysteresis } from './moves'

// feed `kind` every 100 ms from t0 to t1 and return the settled place at the end
const feed = (h: Hysteresis, kind: Parameters<Hysteresis['observe']>[0], t0: number, t1: number) => {
  let out = h.settled
  for (let t = t0; t <= t1; t += 100) out = h.observe(kind, t)
  return out
}

describe('Hysteresis', () => {
  test('the constants are the spec ones', () => {
    expect([HOLD_MS, BACK_MS, GAP_MS]).toEqual([2000, 3000, 800])
  })
  test('a kind must hold for 2 s before the actor leaves the desk', () => {
    const h = new Hysteresis()
    expect(feed(h, 'read', 1000, 2900)).toBe('desk')
    expect(feed(h, 'read', 3000, 3000)).toBe('read')
  })
  test('desk tools and no tool never send the actor anywhere', () => {
    const h = new Hysteresis()
    expect(feed(h, 'desk', 0, 10_000)).toBe('desk')
    expect(feed(h, null, 10_100, 20_000)).toBe('desk')
  })
  test('back to the desk 3 s after the last tool of the settled kind', () => {
    const h = new Hysteresis()
    feed(h, 'web', 0, 2500)
    expect(h.settled).toBe('web')
    expect(feed(h, null, 2600, 5400)).toBe('web')
    expect(feed(h, null, 5500, 5500)).toBe('desk')
  })
  test('a desk tool in between does not count as the settled kind', () => {
    const h = new Hysteresis()
    feed(h, 'read', 0, 2500)
    expect(feed(h, 'desk', 2600, 5400)).toBe('read')
    expect(feed(h, 'desk', 5500, 5500)).toBe('desk')
  })
  test('a short gap between two calls of one kind keeps the hold, a long one restarts it', () => {
    const h = new Hysteresis()
    feed(h, 'read', 0, 1000)
    feed(h, null, 1100, 1700) // 700 ms of nothing, under GAP_MS
    expect(feed(h, 'read', 1800, 2000)).toBe('read')
    const g = new Hysteresis()
    feed(g, 'read', 0, 1000)
    feed(g, null, 1100, 2100) // 1000 ms of nothing, over GAP_MS
    expect(feed(g, 'read', 2200, 3900)).toBe('desk')
    expect(feed(g, 'read', 4000, 4200)).toBe('read')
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
})
