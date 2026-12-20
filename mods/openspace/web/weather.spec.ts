import { describe, expect, test } from 'bun:test'

import { FLASH_MS, LIGHTNING_MIN, LIGHTNING_SPAN, Lightning, chipOf, dropAt, dropCount, untilText, usageParam, weatherOf } from './weather'

describe('weatherOf', () => {
  test('clear under 50, cloudy to 75, rain to 90, storm from 90', () => {
    expect([0, 49.9, 50, 74.9, 75, 89.9, 90, 100].map(weatherOf)).toEqual(['clear', 'clear', 'cloudy', 'cloudy', 'rain', 'rain', 'storm', 'storm'])
  })
})

describe('chipOf', () => {
  const now = 1_000_000_000_000
  test('icon, window, percent and time to reset', () => {
    expect(chipOf({ kind: 'five_hour', pct: 23, resetsAt: now + (3 * 60 + 40) * 60_000 }, now).text).toBe('☀ 5h 23 % · ↻ 3h40')
    expect(chipOf({ kind: 'seven_day', pct: 61.4 }, now).text).toBe('☁ 7j 61 %')
  })
  test('grey up to cloudy, orange for rain, red for storm', () => {
    expect(chipOf({ kind: 'five_hour', pct: 10 }, now).tone).toBe('grey')
    expect(chipOf({ kind: 'five_hour', pct: 60 }, now).tone).toBe('grey')
    expect(chipOf({ kind: 'five_hour', pct: 80 }, now).tone).toBe('orange')
    expect(chipOf({ kind: 'five_hour', pct: 95 }, now).tone).toBe('red')
  })
  test('a reset time already past shows no countdown', () => {
    expect(chipOf({ kind: 'five_hour', pct: 5, resetsAt: now - 1 }, now).text).toBe('☀ 5h 5 %')
  })
})

describe('untilText', () => {
  test('minutes under an hour, hours and minutes under a day, days and hours beyond', () => {
    expect(untilText(40 * 60_000)).toBe('40m')
    expect(untilText((3 * 60 + 40) * 60_000)).toBe('3h40')
    expect(untilText((2 * 24 + 3) * 3_600_000)).toBe('2j03')
    expect(untilText(0)).toBe('0m')
  })
})

describe('usageParam', () => {
  test('0 to 100, clamped, missing or odd is ignored', () => {
    expect(usageParam('?usage=95')).toBe(95)
    expect(usageParam('?usage=250')).toBe(100)
    expect(usageParam('?usage=-4')).toBe(0)
    expect(usageParam('?usage=abc')).toBeNull()
    expect(usageParam('?usage=')).toBeNull()
    expect(usageParam('')).toBeNull()
  })
})

describe('rain', () => {
  test('a few dozen drops for rain, more for a storm, none otherwise', () => {
    expect(dropCount('clear')).toBe(0)
    expect(dropCount('cloudy')).toBe(0)
    expect(dropCount('rain')).toBe(40)
    expect(dropCount('storm')).toBe(70)
  })
  test('a drop is deterministic, stays in the box, falls over time and falls slower when asked', () => {
    const a = dropAt(3, 1000, 320, 180), b = dropAt(3, 1000, 320, 180)
    expect(a).toEqual(b)
    for (let i = 0; i < 70; i++) for (const t of [0, 5000, 123456]) {
      const d = dropAt(i, t, 320, 180)
      expect(d.x).toBeGreaterThanOrEqual(0)
      expect(d.x).toBeLessThan(320)
      expect(d.y).toBeGreaterThanOrEqual(0)
      expect(d.y).toBeLessThan(180)
    }
    expect(dropAt(3, 1100, 320, 180).y).not.toBe(a.y)
    const fast = (dropAt(3, 200, 320, 1_000_000).y - dropAt(3, 0, 320, 1_000_000).y)
    const slow = (dropAt(3, 200, 320, 1_000_000, true).y - dropAt(3, 0, 320, 1_000_000, true).y)
    expect(slow).toBeLessThan(fast)
  })
})

describe('Lightning', () => {
  test('no flash outside a storm or with reduced motion', () => {
    const l = new Lightning()
    for (let t = 0; t < 200_000; t += 100) expect(l.tick(t, false, false, () => 0)).toBe(false)
    for (let t = 0; t < 200_000; t += 100) expect(l.tick(t, true, true, () => 0)).toBe(false)
  })
  test('one flash of about 120 ms every 20 to 40 s, never overlapping', () => {
    const l = new Lightning()
    const flashes: number[] = []
    let was = false
    for (let t = 0; t < 200_000; t += 20) {
      const on = l.tick(t, true, false, () => 0.5)
      if (on && !was) flashes.push(t)
      if (on && flashes.length > 0) expect(t - flashes.at(-1)!).toBeLessThan(FLASH_MS + 20)
      was = on
    }
    expect(flashes.length).toBeGreaterThanOrEqual(4)
    for (let i = 1; i < flashes.length; i++) {
      const gap = flashes[i]! - flashes[i - 1]!
      expect(gap).toBeGreaterThanOrEqual(LIGHTNING_MIN)
      expect(gap).toBeLessThanOrEqual(LIGHTNING_MIN + LIGHTNING_SPAN + 40)
    }
  })
  test('leaving the storm forgets the schedule', () => {
    const l = new Lightning()
    l.tick(0, true, false, () => 0)
    l.tick(100, false, false, () => 0)
    expect(l.tick(100_000, true, false, () => 0)).toBe(false)
  })
})

describe('Lightning sampled by the 100 ms loop', () => {
  test('every flash is on for at least one sample, whatever the sampling step', () => {
    for (const step of [100, 130, 500]) {
      const l = new Lightning()
      let on = 0, was = false
      for (let t = 0; t < 300_000; t += step) {
        const f = l.tick(t, true, false, () => 0.5)
        if (f && !was) on++
        was = f
      }
      // the schedule fires every 30 s: 10 flashes in 300 s, each seen
      expect(on).toBeGreaterThanOrEqual(9)
    }
  })
})
