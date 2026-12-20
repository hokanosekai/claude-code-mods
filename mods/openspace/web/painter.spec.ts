import { describe, expect, test } from 'bun:test'

import { Painter } from './sprites'

const px = (p: Painter, x: number, y: number) => [...p.data.slice((y * p.w + x) * 4, (y * p.w + x) * 4 + 4)]

describe('Painter dim and rect', () => {
  test('dim darkens a painted pixel and leaves an empty one empty', () => {
    const p = new Painter(4, 4)
    p.px(1, 1, '#c8a064')
    p.dim(1, 1, 0.5)
    expect(px(p, 1, 1)).toEqual([100, 80, 50, 255])
    p.dim(2, 2, 0.5)
    expect(px(p, 2, 2)).toEqual([0, 0, 0, 0])
  })
  test('dim ignores points outside the buffer', () => {
    const p = new Painter(2, 2)
    p.dim(-1, 0, 0.5)
    p.dim(2, 1, 0.5)
    p.dim(0, 9, 0.5)
    expect([...p.data].every((v) => v === 0)).toBe(true)
  })
  test('rect fills exactly w by h pixels', () => {
    const p = new Painter(6, 6)
    p.rect(1, 2, 3, 2, '#ff0000')
    let n = 0
    for (let y = 0; y < 6; y++) for (let x = 0; x < 6; x++) if (px(p, x, y)[3] === 255) n++
    expect(n).toBe(6)
    expect(px(p, 1, 2)).toEqual([255, 0, 0, 255])
    expect(px(p, 3, 3)).toEqual([255, 0, 0, 255])
    expect(px(p, 4, 2)[3]).toBe(0)
  })
})
