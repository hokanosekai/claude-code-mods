import { describe, expect, test } from 'bun:test'

import { lightAt } from './daycycle'
import { drawSky } from './sky'
import { Painter } from './sprites'

const sky = (h: number, m = 0) => {
  const p = new Painter(320, 180)
  drawSky(p, lightAt(h * 60 + m))
  return p
}
const count = (p: Painter, rgb: [number, number, number]) => {
  let n = 0
  for (let i = 0; i < p.data.length; i += 4) if (p.data[i] === rgb[0] && p.data[i + 1] === rgb[1] && p.data[i + 2] === rgb[2]) n++
  return n
}
const LAMP: [number, number, number] = [0xff, 0xd7, 0x6a]

describe('sky', () => {
  test('every pixel is painted, and the same light draws the same sky', () => {
    const a = sky(13)
    expect(a.data.filter((_, i) => i % 4 === 3).every((v) => v === 255)).toBe(true)
    expect(sky(13).data).toEqual(a.data)
  })
  test('the sky is a gradient: the top and the bottom of the page differ, and day differs from night', () => {
    const d = sky(13), n = sky(3)
    expect([...d.data.slice(0, 3)]).not.toEqual([...d.data.slice(((180 - 1) * 320) * 4, ((180 - 1) * 320) * 4 + 3)])
    expect([...d.data.slice(0, 3)]).not.toEqual([...n.data.slice(0, 3)])
  })
  test('the windows of the city are lit at night and dark by day', () => {
    expect(count(sky(13), LAMP)).toBe(0)
    expect(count(sky(3), LAMP)).toBeGreaterThan(50)
    expect(count(sky(19, 30), LAMP)).toBeGreaterThan(0)
    expect(count(sky(19, 30), LAMP)).toBeLessThan(count(sky(3), LAMP))
  })
  test('the skyline stands on the bottom row and leaves the top of the page to the sky', () => {
    const p = sky(13)
    const bottom = [...p.data.slice(((180 - 1) * 320) * 4, ((180 - 1) * 320) * 4 + 3)]
    const gradientBottom = lightAt(13 * 60).bottom
    expect(bottom).not.toEqual([parseInt(gradientBottom.slice(1, 3), 16), parseInt(gradientBottom.slice(3, 5), 16), parseInt(gradientBottom.slice(5, 7), 16)])
  })
  test('the painter alpha of the caller is restored, and the sky is opaque whatever it was', () => {
    const p = new Painter(320, 180)
    p.alpha = 0.3
    drawSky(p, lightAt(13 * 60))
    expect(p.alpha).toBe(0.3)
    expect(p.data.filter((_, i) => i % 4 === 3).every((v) => v === 255)).toBe(true)
    const q = new Painter(320, 180)
    drawSky(q, lightAt(13 * 60))
    expect(p.data).toEqual(q.data)
  })
})
