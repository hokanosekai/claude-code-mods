import { describe, expect, test } from 'claude-code/testing'

import { limitsOf } from '../hooks/limits'

describe('limitsOf', () => {
  test('keeps the two plan windows, the reset time as a ms epoch, drops the other kinds', () => {
    const at = '2026-12-20T20:00:00.000Z'
    expect(limitsOf({ rateLimits: [{ kind: 'five_hour', percentUsed: 23, resetsAt: at }, { kind: 'seven_day', percentUsed: 61.5 }, { kind: 'opus_week', percentUsed: 9 }] })).toEqual([
      { kind: 'five_hour', pct: 23, resetsAt: Date.parse(at) },
      { kind: 'seven_day', pct: 61.5 },
    ])
  })
  test('a missing or odd read gives none, a row without a finite percent is dropped', () => {
    expect(limitsOf(undefined)).toEqual([])
    expect(limitsOf({})).toEqual([])
    expect(limitsOf({ rateLimits: 'x' })).toEqual([])
    expect(limitsOf({ rateLimits: [{ kind: 'five_hour', percentUsed: Number.NaN }, null, { kind: 'seven_day' }] })).toEqual([])
  })
  test('a bad reset time is left out, the window stays', () => {
    expect(limitsOf({ rateLimits: [{ kind: 'five_hour', percentUsed: 5, resetsAt: 'soon' }] })).toEqual([{ kind: 'five_hour', pct: 5 }])
  })
})
