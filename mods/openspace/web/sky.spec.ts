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

describe('sky weather', () => {
  const noon = (kind?: 'clear' | 'cloudy' | 'rain' | 'storm') => {
    const p = new Painter(320, 180)
    drawSky(p, lightAt(12 * 60), kind)
    return p
  }
  const sum = (p: Painter) => { let n = 0; for (let i = 0; i < p.data.length; i += 4) n += p.data[i]! + p.data[i + 1]! + p.data[i + 2]!; return n }
  const SUN: [number, number, number] = [0xff, 0xf2, 0xa0]
  test('the default is the clear sky of before', () => expect(noon().data).toEqual(noon('clear').data))
  test('the worse the weather the darker the sky', () => {
    expect(sum(noon('cloudy'))).toBeLessThan(sum(noon('clear')))
    expect(sum(noon('rain'))).toBeLessThan(sum(noon('cloudy')))
    expect(sum(noon('storm'))).toBeLessThan(sum(noon('rain')))
  })
  test('the sun is there when clear and gone in a storm', () => {
    expect(count(noon('clear'), SUN)).toBeGreaterThan(0)
    expect(count(noon('storm'), SUN)).toBe(0)
  })
  test('clouds show at night when it is not clear, and the same light gives the same sky', () => {
    const night = (k: 'clear' | 'storm') => { const p = new Painter(320, 180); drawSky(p, lightAt(2 * 60), k); return p }
    expect(night('storm').data).not.toEqual(night('clear').data)
    expect(noon('rain').data).toEqual(noon('rain').data)
  })
})
