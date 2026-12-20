import { describe, expect, test } from 'bun:test'

import { blendAt, DAY_LIGHT, HALF_WINDOW, lightAt, lightKey, lit, moonT, phaseNow, phaseOfMinute, sunT } from './daycycle'

const hm = (h: number, m = 0) => h * 60 + m

describe('phases', () => {
  test('night 21:00 to 6:00, dawn 6 to 8, day 8 to 18, dusk 18 to 21', () => {
    expect([0, hm(3), hm(5, 59), hm(6), hm(7, 59), hm(8), hm(13), hm(17, 59), hm(18), hm(20, 59), hm(21), hm(23, 59)].map(phaseOfMinute)).toEqual(
      ['night', 'night', 'night', 'dawn', 'dawn', 'day', 'day', 'day', 'dusk', 'dusk', 'night', 'night'],
    )
  })
  test('away from a boundary the blend is a single phase', () => {
    for (const [m, p] of [[hm(3), 'night'], [hm(7), 'dawn'], [hm(13), 'day'], [hm(19, 30), 'dusk'], [hm(23), 'night']] as const) expect(blendAt(m)).toEqual({ a: p, b: p, k: 0 })
  })
  test('each boundary blends over 30 minutes, centred on it', () => {
    expect(HALF_WINDOW * 2).toBe(30)
    expect(blendAt(hm(5, 45))).toEqual({ a: 'night', b: 'dawn', k: 0 })
    expect(blendAt(hm(6))).toEqual({ a: 'night', b: 'dawn', k: 0.5 })
    expect(blendAt(hm(6, 14)).k).toBeCloseTo(29 / 30)
    expect(blendAt(hm(6, 15))).toEqual({ a: 'dawn', b: 'dawn', k: 0 })
    expect(blendAt(hm(8))).toEqual({ a: 'dawn', b: 'day', k: 0.5 })
    expect(blendAt(hm(18))).toEqual({ a: 'day', b: 'dusk', k: 0.5 })
    expect(blendAt(hm(21, 10))).toMatchObject({ a: 'dusk', b: 'night' })
    expect(blendAt(hm(21, 10)).k).toBeCloseTo(25 / 30)
  })
  test('the HUD shows the phase the blend is closer to; minutes wrap around midnight', () => {
    expect([hm(5, 50), hm(6, 5), hm(21, 20), hm(12)].map(phaseNow)).toEqual(['night', 'dawn', 'night', 'day'])
    expect(blendAt(hm(3) + 1440)).toEqual(blendAt(hm(3)))
    expect(blendAt(-1)).toEqual(blendAt(1439))
  })
})

describe('light', () => {
  test('the four phases have their own sky, tint and night factor', () => {
    const l = [hm(3), hm(7), hm(13), hm(19, 30)].map(lightAt)
    expect(l.map((x) => x.night)).toEqual([1, 0.25, 0, 0.4])
    expect(new Set(l.map((x) => x.top)).size).toBe(4)
    expect(lightAt(hm(13)).mul).toEqual([1, 1, 1])
    expect(lightAt(hm(3)).mul[2]).toBeGreaterThan(lightAt(hm(3)).mul[0])
    expect(lightAt(hm(19, 30)).mul[2]).toBeLessThan(lightAt(hm(19, 30)).mul[0])
    expect(DAY_LIGHT).toEqual(lightAt(hm(12)))
  })
  test('a blend is halfway between its two phases at the boundary', () => {
    const mid = lightAt(hm(8))
    expect(mid.night).toBeCloseTo(0.125)
    expect(mid.mul[1]).toBeCloseTo(0.965)
  })
  test('the key changes with the step of a blend, never within one', () => {
    expect(lightKey(hm(13))).toBe(lightKey(hm(14)))
    expect(lightKey(hm(13))).not.toBe(lightKey(hm(3)))
    const keys = new Set<number>()
    for (let m = hm(5, 45); m < hm(6, 15); m++) keys.add(lightKey(m))
    expect(keys.size).toBe(7)
    expect(lightKey(hm(6, 14))).not.toBe(lightKey(hm(6, 16)))
  })
  test('sun and moon arcs: the sun from 6:00 to 18:00, the moon from 18:00 to 6:00', () => {
    expect([hm(5), hm(6), hm(12), hm(18), hm(19)].map(sunT)).toEqual([null, 0, 0.5, 1, null])
    expect([hm(12), hm(18), hm(0), hm(5, 59), hm(6, 1)].map(moonT)).toEqual([null, 0, 0.5, 0.9986111111111111, null])
  })
  test('lit() divides by the tint and clamps, so a baked pixel survives the tint', () => {
    expect(lit('#102030', [0.5, 0.5, 0.5])).toBe('#204060')
    expect(lit('#ffffff', [0.5, 0.5, 0.5])).toBe('#ffffff')
    expect(lit('#336699', [1, 1, 1])).toBe('#336699')
  })
})
