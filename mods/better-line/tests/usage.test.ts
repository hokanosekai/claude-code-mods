import { describe, expect, test } from 'claude-code/testing'

import { addSample, bar, colorFor, contextColor, countdown, isStale, projectEta, visibleWindows } from '../hooks/usage'

const NOW = Date.parse('2026-10-03T12:00:00Z')
const at = (ms: number) => new Date(NOW + ms).toISOString()
const MIN = 60_000
const HOUR = 60 * MIN

describe('usage helpers', () => {
  test('bars are 4 cells wide by default', () => {
    expect(bar(0)).toBe('▁▁▁▁')
    expect(bar(14)).toBe('▅▁▁▁')
    expect(bar(55)).toBe('██▂▁')
    expect(bar(100)).toBe('████')
    expect(bar(150)).toBe('████')
    expect(bar(50, 5)).toBe('██▅▁▁')
  })

  test('usage windows turn yellow at 75 and red at 90', () => {
    expect(colorFor(74.9)).toBe('green')
    expect(colorFor(75)).toBe('yellow')
    expect(colorFor(89.9)).toBe('yellow')
    expect(colorFor(90)).toBe('red')
  })

  test('the context turns yellow at 50 and red at 80', () => {
    expect(contextColor(0)).toBe('green')
    expect(contextColor(49.9)).toBe('green')
    expect(contextColor(50)).toBe('yellow')
    expect(contextColor(79.9)).toBe('yellow')
    expect(contextColor(80)).toBe('red')
    expect(contextColor(100)).toBe('red')
  })

  test('countdowns read 2h45, 45m, 1d20', () => {
    expect(countdown(2 * HOUR + 45 * MIN)).toBe('2h45')
    expect(countdown(2 * HOUR + 10 * MIN)).toBe('2h10')
    expect(countdown(45 * MIN)).toBe('45m')
    expect(countdown(44 * HOUR)).toBe('1d20')
    expect(countdown(3 * 24 * HOUR + 4 * HOUR)).toBe('3d04')
    expect(countdown(-5)).toBe('now')
  })

  test('only the 5h and 7d windows show, 5h first, stale ones hidden', () => {
    const windows = [
      { kind: 'spend_limit', percentUsed: 120 },
      { kind: 'seven_day', percentUsed: 18, resetsAt: at(80 * HOUR) },
      { kind: 'five_hour', percentUsed: 42, resetsAt: at(10 * MIN) },
    ]
    expect(visibleWindows(windows, NOW).map(w => w.kind)).toEqual(['five_hour', 'seven_day'])
    // 11 minutes later the 5h window is past its reset and waits for a fresh reading
    expect(visibleWindows(windows, NOW + 11 * MIN).map(w => w.kind)).toEqual(['seven_day'])
    expect(isStale({ kind: 'five_hour', percentUsed: 1, resetsAt: at(-1) }, NOW)).toBe(true)
    expect(isStale({ kind: 'five_hour', percentUsed: 1 }, NOW)).toBe(false)
  })
})

describe('projectEta', () => {
  const reset = at(3 * HOUR)
  const w = (pct: number, resetsAt = reset) => ({ kind: 'five_hour', percentUsed: pct, resetsAt })
  const samples = (...pcts: number[]) => pcts.map((pct, i) => ({ t: NOW + i * 10 * MIN, pct, resetsAt: reset }))

  test('no history, or under 5 minutes of it: no estimate', () => {
    expect(projectEta([], w(50), NOW)).toBeNull()
    expect(projectEta([{ t: NOW, pct: 40, resetsAt: reset }], w(40), NOW)).toBeNull()
    const short = [{ t: NOW, pct: 40, resetsAt: reset }, { t: NOW + 4 * MIN, pct: 50, resetsAt: reset }]
    expect(projectEta(short, w(50), NOW + 4 * MIN)).toBeNull()
  })

  test('a flat slope gives no estimate', () => {
    expect(projectEta(samples(50, 50, 50), w(50), NOW + 20 * MIN)).toBeNull()
  })

  test('hits 100 % before the reset: the time left at the recent slope', () => {
    // 10 points per 10 min, 80 % now: 20 points left, 20 min
    expect(projectEta(samples(60, 70, 80), w(80), NOW + 20 * MIN)).toBe(20 * MIN)
  })

  test('would not hit before the reset: no estimate', () => {
    // 1 point per 10 min, 50 % now: 500 min left, the reset is in 160
    expect(projectEta(samples(48, 49, 50), w(50), NOW + 20 * MIN)).toBeNull()
  })

  test('the buffer starts over on a new reset time or a lower percent', () => {
    const old = samples(60, 70)
    const now = NOW + 20 * MIN
    expect(addSample(old, [w(80)], now).map(s => s.pct)).toEqual([60, 70, 80])
    expect(addSample(old, [w(75, at(8 * HOUR))], now).map(s => s.pct)).toEqual([75])
    expect(addSample(old, [w(5)], now).map(s => s.pct)).toEqual([5])
  })

  test('old samples fall out, the count is capped', () => {
    expect(addSample(samples(60, 70), [w(80)], NOW + 35 * MIN).map(s => s.pct)).toEqual([70, 80])
    const many = Array.from({ length: 200 }, (_, i) => ({ t: NOW + i * 1000, pct: 10, resetsAt: reset }))
    expect(addSample(many, [w(10)], NOW + 200_000)).toHaveLength(120)
  })
})
