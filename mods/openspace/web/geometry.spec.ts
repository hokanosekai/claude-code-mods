import { describe, expect, test } from 'bun:test'

import { fitScale, toGrid, toScreen } from './iso'
import { CANVAS_H, CANVAS_W, DESKS, DOOR_CELL, seatSpots, walkable, RD, RW } from './layout'
import { bfs } from './path'

describe('iso', () => {
  test('toGrid inverts toScreen at z = 0', () => {
    const o = { x: 100, y: 50 }
    const p = toScreen(3.5, 2.25, 0, o)
    const g = toGrid(p.x, p.y, o)
    expect(g.gx).toBeCloseTo(3.5)
    expect(g.gy).toBeCloseTo(2.25)
  })
  test('fitScale picks the largest integer zoom that fits, between 2 and 4', () => {
    expect(fitScale(1440, 900, 328, 230)).toBe(3)
    expect(fitScale(4000, 4000, 328, 230)).toBe(4)
    expect(fitScale(300, 200, 328, 230)).toBe(2)
  })
})

describe('layout', () => {
  test('twelve desks, none on the same cells', () => {
    expect(DESKS.length).toBe(12)
    const cells = DESKS.flatMap((d) => [`${d.gx},${d.gy}`, `${d.gx + 1},${d.gy}`])
    expect(new Set(cells).size).toBe(24)
  })
  test('every stand spot is reachable from the door', () => {
    for (let i = 0; i < 12; i++) {
      const s = seatSpots(i).stand
      expect(bfs(walkable, DOOR_CELL, { x: Math.floor(s.gx), y: Math.floor(s.gy) })).not.toBeNull()
    }
  })
  test('agent spots stay inside the room', () => {
    for (let i = 0; i < 12; i++) for (const a of seatSpots(i).agents) {
      expect(a.gx).toBeGreaterThan(0)
      expect(a.gx).toBeLessThan(RW)
      expect(a.gy).toBeGreaterThan(0)
      expect(a.gy).toBeLessThan(RD)
    }
  })
  test('the canvas holds the room', () => {
    expect(CANVAS_W).toBe(328)
    expect(CANVAS_H).toBe(230)
  })
})

describe('bfs', () => {
  test('goes around a wall', () => {
    const wall = new Set(['1,0', '1,1'])
    const walk = (x: number, y: number) => x >= 0 && y >= 0 && x < 3 && y < 3 && !wall.has(`${x},${y}`)
    expect(bfs(walk, { x: 0, y: 0 }, { x: 2, y: 0 })).toEqual([{ x: 0, y: 0 }, { x: 0, y: 1 }, { x: 0, y: 2 }, { x: 1, y: 2 }, { x: 2, y: 2 }, { x: 2, y: 1 }, { x: 2, y: 0 }])
  })
  test('no way, or a blocked target, gives null', () => {
    const walk = (x: number, y: number) => x === 0 && y === 0
    expect(bfs(walk, { x: 0, y: 0 }, { x: 1, y: 0 })).toBeNull()
  })
})
