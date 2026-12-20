import { describe, expect, test } from 'bun:test'

import { SEATS } from '../shared/wire'
import { DESKS, DOOR_CELL, RD, RW, seatSpots, walkable, type GridPt } from './layout'
import { bfs } from './path'
import { SPOTS, type SpotKind } from './spots'

const cell = (p: GridPt) => `${Math.floor(p.gx)},${Math.floor(p.gy)}`
const ofKind = (k: SpotKind) => SPOTS.filter((s) => s.kind === k)

describe('spots', () => {
  test('three at the bookshelf, four at the windows, four at the whiteboard, five at the coffee machine', () => {
    expect(ofKind('read').length).toBe(3)
    expect(ofKind('web').length).toBe(4)
    expect(ofKind('plan').length).toBe(4)
    expect(ofKind('coffee').length).toBe(5)
  })
  test('the coffee machine is against the right wall, its own cells are not walkable', () => {
    for (const k of ofKind('coffee')) expect(k.flip).toBe(false)
    expect(walkable(14, 0)).toBe(false)
    expect(walkable(15, 0)).toBe(false)
    expect(walkable(9, 0)).toBe(true)
    expect(walkable(10, 0)).toBe(true)
  })
  test('every spot is inside the room, walkable and reachable from the door', () => {
    for (const s of SPOTS) {
      expect(s.at.gx).toBeGreaterThan(0)
      expect(s.at.gx).toBeLessThan(RW)
      expect(s.at.gy).toBeGreaterThan(0)
      expect(s.at.gy).toBeLessThan(RD)
      const c = { x: Math.floor(s.at.gx), y: Math.floor(s.at.gy) }
      expect(walkable(c.x, c.y)).toBe(true)
      expect(bfs(walkable, DOOR_CELL, c)).not.toBeNull()
    }
  })
  test('a spot is never a desk cell, nor the cell of a seat stand or of a subagent spot, nor another spot', () => {
    const desks = new Set(DESKS.flatMap((d) => [`${d.gx},${d.gy}`, `${d.gx + 1},${d.gy}`]))
    const stands = new Set(Array.from({ length: SEATS }, (_, i) => cell(seatSpots(i).stand)))
    const agents = new Set(Array.from({ length: SEATS }, (_, i) => seatSpots(i).agents.map(cell)).flat())
    const seen = new Set<string>()
    for (const s of SPOTS) {
      const c = cell(s.at)
      expect(desks.has(c)).toBe(false)
      expect(stands.has(c)).toBe(false)
      expect(agents.has(c)).toBe(false)
      expect(seen.has(c)).toBe(false)
      seen.add(c)
    }
  })
  test('the bookshelf and the whiteboard are on the left wall, the windows on the right wall', () => {
    for (const s of ofKind('read')) expect(s.flip).toBe(true)
    for (const s of ofKind('plan')) expect(s.flip).toBe(true)
    for (const s of ofKind('web')) expect(s.flip).toBe(false)
  })
})

describe('subagent homes', () => {
  test('all 16 seats: every home is walkable and reachable from the door', () => {
    for (let seat = 0; seat < SEATS; seat++) {
      for (const h of seatSpots(seat).agents) {
        const c = { x: Math.floor(h.gx), y: Math.floor(h.gy) }
        expect(walkable(c.x, c.y)).toBe(true)
        expect(bfs(walkable, DOOR_CELL, c)).not.toBeNull()
      }
    }
  })
})
