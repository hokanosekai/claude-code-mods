import { describe, expect, test } from 'bun:test'

import { HORIZON, iconFor, MOON, SUN } from './icons'

describe('icons', () => {
  test('every icon is 9 rows of 9', () => {
    for (const m of [SUN, MOON, HORIZON]) {
      expect(m.length).toBe(9)
      for (const r of m) expect(r.length).toBe(9)
    }
  })
  test('the moon by night, the sun by day, a low sun at dawn and dusk', () => {
    expect(iconFor('night')).toBe(MOON)
    expect(iconFor('day')).toBe(SUN)
    expect(iconFor('dawn')).toBe(HORIZON)
    expect(iconFor('dusk')).toBe(HORIZON)
  })
})
