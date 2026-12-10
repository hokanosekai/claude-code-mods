import { describe, expect, test } from 'claude-code/testing'

import { bar, colorFor, contextColor, countdown, isStale, visibleWindows } from '../hooks/usage'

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
