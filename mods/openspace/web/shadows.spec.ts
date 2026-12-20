import { describe, expect, test } from 'bun:test'

import { CANVAS_H, CANVAS_W, DESKS } from './layout'
import { at, Painter } from './sprites'
import { applyMask, avatarShadow, buildMask, FOOTPRINTS, FULL, onFloor, SHADE, TABLE_FOOTPRINTS } from './shadows'

const solid = () => {
  const p = new Painter(CANVAS_W, CANVAS_H)
  for (let i = 0; i < p.data.length; i += 4) { p.data[i] = 200; p.data[i + 1] = 200; p.data[i + 2] = 200; p.data[i + 3] = 255 }
  return p
}
const px = (p: Painter, x: number, y: number) => p.data[(Math.round(y) * p.w + Math.round(x)) * 4] as number

describe('floor', () => {
  test('the floor is the room diamond', () => {
    expect(onFloor(...at(8, 6))).toBe(true)
    expect(onFloor(...at(0.5, 0.5))).toBe(true)
    expect(onFloor(...at(-1, 3))).toBe(false)
    expect(onFloor(2, 2)).toBe(false)
  })
})

describe('furniture mask', () => {
  const m = buildMask()
  test('one footprint per desk plus the shelf, the machine and three plants', () => expect(FOOTPRINTS.length).toBe(DESKS.length + 5))
  test('indexes are unique and sorted, coverage is full or rim, everything is on the floor', () => {
    expect(m.idx.length).toBe(m.val.length)
    expect(m.idx.length).toBeGreaterThan(3000)
    for (let j = 1; j < m.idx.length; j++) expect(m.idx[j]!).toBeGreaterThan(m.idx[j - 1]!)
    for (let j = 0; j < m.idx.length; j += 17) {
      expect([FULL, 128]).toContain(m.val[j]!)
      expect(onFloor(m.idx[j]! % CANVAS_W, Math.floor(m.idx[j]! / CANVAS_W))).toBe(true)
    }
  })
  test('applied, it darkens the floor under a desk and leaves the aisle alone', () => {
    const p = solid()
    applyMask(p, m)
    const d = DESKS[0]!
    const under = at(d.gx + 1.2, d.gy + 0.7)
    expect(px(p, ...under)).toBeLessThan(200)
    expect(px(p, ...under)).toBeGreaterThanOrEqual(Math.floor(200 * SHADE))
    expect(px(p, ...at(8, 6.5))).toBe(200)
  })
  test('where nothing is painted it paints nothing', () => {
    const p = new Painter(CANVAS_W, CANVAS_H)
    applyMask(p, m)
    expect(p.data.every((v) => v === 0)).toBe(true)
  })
})

describe('avatar shadow', () => {
  test('an ellipse under the feet, on the floor only', () => {
    const p = solid()
    const [x, y] = at(8, 6)
    avatarShadow(p, x, y, 6, 2)
    expect(px(p, x, y)).toBe(Math.floor(200 * SHADE))
    expect(px(p, x + 4, y)).toBeLessThan(200)
    expect(px(p, x + 12, y)).toBe(200)
    expect(px(p, x, y + 6)).toBe(200)
    const q = solid()
    avatarShadow(q, 4, 4, 6, 2) // off the floor
    expect(q.data.every((v, i) => v === (i % 4 === 3 ? 255 : 200))).toBe(true)
  })
})

describe('table shadows', () => {
  test('two tables cast more shadow than one, one more than none; the footprint list of the room is unchanged', () => {
    expect(FOOTPRINTS.length).toBe(DESKS.length + 5)
    expect(TABLE_FOOTPRINTS.length).toBe(2)
    const n = (tables: number) => buildMask(CANVAS_W, CANVAS_H, tables).idx.length
    expect(n(2)).toBeGreaterThan(n(1))
    expect(n(1)).toBeGreaterThan(n(0))
  })
})
