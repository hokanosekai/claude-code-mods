import { describe, expect, test } from 'bun:test'

import type { Limit } from '../shared/wire'
import { READING_MS, weatherOf } from './weather'

const s = (limits: Limit[], limitsAt = 1000, stale = false) => ({ limits, limitsAt, stale })

describe('weatherOf', () => {
  test('null with no reading at all', () => {
    expect(weatherOf([], 2000)).toBeNull()
    expect(weatherOf([s([])], 2000)).toBeNull()
  })
  test('the most used window across the sessions wins, with its reset time', () => {
    const w = weatherOf([s([{ kind: 'five_hour', pct: 23 }]), s([{ kind: 'seven_day', pct: 81, resetsAt: 9e12 }])], 2000)
    expect(w).toEqual({ kind: 'seven_day', pct: 81, resetsAt: 9e12 })
  })
  test('a reading older than 10 minutes is ignored, at exactly 10 minutes it still counts', () => {
    const one = [s([{ kind: 'five_hour', pct: 50 }], 1000)]
    expect(weatherOf(one, 1000 + READING_MS)).toEqual({ kind: 'five_hour', pct: 50 })
    expect(weatherOf(one, 1000 + READING_MS + 1)).toBeNull()
  })
  test('a stale session is ignored', () => {
    expect(weatherOf([s([{ kind: 'five_hour', pct: 99 }], 1000, true)], 2000)).toBeNull()
  })
  test('a window whose reset has passed counts as 0 and drops its reset time', () => {
    expect(weatherOf([s([{ kind: 'five_hour', pct: 90, resetsAt: 1500 }])], 2000)).toEqual({ kind: 'five_hour', pct: 0 })
    expect(weatherOf([s([{ kind: 'five_hour', pct: 90, resetsAt: 1500 }]), s([{ kind: 'seven_day', pct: 10 }])], 2000)).toEqual({ kind: 'seven_day', pct: 10 })
  })
  test('a tie goes to the 5 hour window', () => {
    expect(weatherOf([s([{ kind: 'seven_day', pct: 40 }, { kind: 'five_hour', pct: 40 }])], 2000)?.kind).toBe('five_hour')
  })
})
