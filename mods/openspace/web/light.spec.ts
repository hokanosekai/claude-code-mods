import { describe, expect, test } from 'bun:test'

import { glow, tint } from './light'
import { Painter } from './sprites'

const filled = () => {
  const p = new Painter(6, 6)
  p.rect(0, 0, 3, 6, '#c8c8c8')
  return p
}
describe('light', () => {
  test('tint multiplies painted pixels and leaves empty ones', () => {
    const p = filled()
    tint(p, [0.5, 0.25, 1])
    expect([...p.data.slice(0, 4)]).toEqual([100, 50, 200, 255])
    expect([...p.data.slice(4 * 5, 4 * 5 + 4)]).toEqual([0, 0, 0, 0])
  })
  test('full daylight is a no-op', () => {
    const p = filled()
    const before = p.data.slice()
    tint(p, [1, 1, 1])
    expect(p.data).toEqual(before)
  })
  test('a glow blends a colour in, stronger in the core than on the rim, and restores the alpha', () => {
    const p = new Painter(20, 20)
    p.rect(0, 0, 20, 20, '#000000')
    p.alpha = 0.7
    glow(p, 10, 10, 6, 6, '#ffffff', 0.5)
    expect(p.alpha).toBe(0.7)
    const at = (x: number, y: number) => p.data[(y * 20 + x) * 4] as number
    expect(at(10, 10)).toBeGreaterThan(at(15, 10))
    expect(at(15, 10)).toBeGreaterThan(0)
    expect(at(0, 0)).toBe(0)
  })
})
