import { describe, expect, test } from 'bun:test'

import { fitScale, toGrid, toScreen } from './iso'
import { CANVAS_H, CANVAS_W, DESKS, DOOR_CELL, ISLAND_RECTS, RUGS, rugColor, rugRepos, seatSpots, walkable, RD, RW, LIFT_POS, TABLES, tablesOn } from './layout'
import { bfs } from './path'
import { ISLAND_SIZE, SEATS, islandOf } from '../shared/wire'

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
  const cell = (p: { gx: number; gy: number }) => `${Math.floor(p.gx)},${Math.floor(p.gy)}`
  test('sixteen desks, none on the same cells', () => {
    expect(DESKS.length).toBe(16)
    const cells = DESKS.flatMap((d) => [`${d.gx},${d.gy}`, `${d.gx + 1},${d.gy}`])
    expect(new Set(cells).size).toBe(32)
  })
  test('the four desks of an island form a 2 by 2 block, islands are apart', () => {
    for (let k = 0; k < 4; k++) {
      const ds = DESKS.slice(k * ISLAND_SIZE, (k + 1) * ISLAND_SIZE)
      expect(new Set(ds.map((d) => d.gx)).size).toBe(2)
      expect(new Set(ds.map((d) => d.gy)).size).toBe(2)
      expect(Math.max(...ds.map((d) => d.gx)) - Math.min(...ds.map((d) => d.gx))).toBe(2)
      expect(Math.max(...ds.map((d) => d.gy)) - Math.min(...ds.map((d) => d.gy))).toBe(3)
    }
    expect(islandOf(5)).toBe(1)
    expect(DESKS[4]).toEqual({ gx: 10, gy: 2 })
    expect(DESKS[15]).toEqual({ gx: 12, gy: 11 })
  })
  test('every stand spot is on its own free cell and reachable from the door', () => {
    const cells = new Set<string>()
    for (let i = 0; i < SEATS; i++) {
      const s = seatSpots(i).stand
      expect(walkable(Math.floor(s.gx), Math.floor(s.gy))).toBe(true)
      expect(bfs(walkable, DOOR_CELL, { x: Math.floor(s.gx), y: Math.floor(s.gy) })).not.toBeNull()
      cells.add(cell(s))
    }
    expect(cells.size).toBe(SEATS)
  })
  test('agent spots stay inside the room, on free cells, and apart from each other', () => {
    const all = Array.from({ length: SEATS }, (_, i) => seatSpots(i).agents).flat()
    expect(all.length).toBe(SEATS * 3)
    for (const a of all) {
      expect(a.gx).toBeGreaterThan(0)
      expect(a.gx).toBeLessThan(RW)
      expect(a.gy).toBeGreaterThan(0)
      expect(a.gy).toBeLessThan(RD)
      expect(walkable(Math.floor(a.gx), Math.floor(a.gy))).toBe(true)
    }
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
      expect(Math.hypot(all[i]!.gx - all[j]!.gx, all[i]!.gy - all[j]!.gy)).toBeGreaterThan(0.85)
    }
  })
  test('subagent spots sit on the outer side of the island, away from the aisle', () => {
    expect(seatSpots(0).agents[0]!.gx).toBeCloseTo(2.45)
    expect(seatSpots(1).agents[0]!.gx).toBeCloseTo(7.45)
    expect(seatSpots(4).agents[0]!.gx).toBeCloseTo(9.45)
    expect(seatSpots(5).agents[0]!.gx).toBeCloseTo(14.45)
  })
  test('the canvas holds the room', () => {
    expect(CANVAS_W).toBe(412)
    expect(CANVAS_H).toBe(272)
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

describe('rugs', () => {
  test('rugRepos gives the repo of the oldest occupant of each island, null when empty', () => {
    const r = rugRepos([
      { seat: 1, arrivedAt: 50, repo: 'b' },
      { seat: 0, arrivedAt: 10, repo: 'a' },
      { seat: 5, arrivedAt: 5, repo: 'c' },
      { seat: null, arrivedAt: 0, repo: 'z' },
    ])
    expect(r).toEqual(['a', 'c', null, null])
  })
  test('the colour is stable per repo and comes from the palette', () => {
    expect(rugColor('infra')).toBe(rugColor('infra'))
    expect(RUGS).toContain(rugColor('infra'))
    expect(new Set(['a', 'b', 'c', 'd', 'e'].map(rugColor)).size).toBeGreaterThan(2)
  })
  test('the four rugs are apart, inside the room, and cover their own desks', () => {
    expect(ISLAND_RECTS.length).toBe(4)
    ISLAND_RECTS.forEach((r, k) => {
      expect(r.x0).toBeGreaterThan(0)
      expect(r.x1).toBeLessThan(RW)
      expect(r.y0).toBeGreaterThan(0)
      expect(r.y1).toBeLessThan(RD)
      for (const d of DESKS.slice(k * 4, k * 4 + 4)) {
        expect(d.gx).toBeGreaterThanOrEqual(r.x0)
        expect(d.gx + 2).toBeLessThanOrEqual(r.x1)
        expect(d.gy).toBeGreaterThanOrEqual(r.y0)
        expect(d.gy + 1).toBeLessThanOrEqual(r.y1)
      }
    })
    for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) {
      const a = ISLAND_RECTS[i]!, b = ISLAND_RECTS[j]!
      expect(a.x1 <= b.x0 || b.x1 <= a.x0 || a.y1 <= b.y0 || b.y1 <= a.y0).toBe(true)
    }
  })
})

describe('lift and meeting tables', () => {
  test('the room is 17 rows deep', () => expect(RD).toBe(17))
  test('the lift is on the left wall, inside the room, walkable and reachable from the door', () => {
    expect(LIFT_POS.gx).toBeLessThan(1)
    expect(LIFT_POS.gy).toBeLessThan(RD)
    expect(walkable(Math.floor(LIFT_POS.gx), Math.floor(LIFT_POS.gy))).toBe(true)
    expect(bfs(walkable, DOOR_CELL, { x: Math.floor(LIFT_POS.gx), y: Math.floor(LIFT_POS.gy) })).not.toBeNull()
  })
  test('two tables of 2 by 1 cells, blocked, inside the room; floor 0 shows two, a repo floor one', () => {
    expect(TABLES.length).toBe(2)
    for (const t of TABLES) {
      expect(walkable(t.gx, t.gy)).toBe(false)
      expect(walkable(t.gx + 1, t.gy)).toBe(false)
      expect(t.gx + 2).toBeLessThan(RW)
      expect(t.gy + 1).toBeLessThan(RD)
    }
    expect([tablesOn(0), tablesOn(1), tablesOn(5)]).toEqual([2, 1, 1])
  })
})
