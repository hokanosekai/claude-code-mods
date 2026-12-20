import { describe, expect, test } from 'bun:test'

import { SEATS } from '../shared/wire'
import { DESKS, DOOR_CELL, RD, RW, seatSpots, TABLES, walkable, type GridPt } from './layout'
import { bfs } from './path'
import { MEETING_SEATS, SPOTS, STANDING, meetingSpot, type SpotKind } from './spots'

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

describe('meeting spots', () => {
  test('six seats around each of the two tables, seat 0 at the head, the table index and seat index on the spot', () => {
    expect(ofKind('meeting').length).toBe(12)
    expect(MEETING_SEATS).toBe(6)
    for (let t = 0; t < 2; t++) {
      const seats = SPOTS.filter((s) => s.kind === 'meeting' && s.table === t).map((s) => s.seat)
      expect(seats).toEqual([0, 1, 2, 3, 4, 5])
    }
  })
  test('every seat and every standing cell is walkable, reachable and never a table cell', () => {
    const tableCells = new Set(TABLES.flatMap((t) => [`${t.gx},${t.gy}`, `${t.gx + 1},${t.gy}`]))
    TABLES.forEach((t, table) => {
      for (let k = 0; k < MEETING_SEATS; k++) {
        const at = (SPOTS[meetingSpot(table, k)] as (typeof SPOTS)[number]).at
        expect(walkable(Math.floor(at.gx), Math.floor(at.gy))).toBe(true)
        expect(tableCells.has(cell(at))).toBe(false)
        expect(bfs(walkable, DOOR_CELL, { x: Math.floor(at.gx), y: Math.floor(at.gy) })).not.toBeNull()
      }
      for (const d of STANDING) {
        const c = { gx: t.gx + d.dx, gy: t.gy + d.dy }
        expect(walkable(Math.floor(c.gx), Math.floor(c.gy))).toBe(true)
        expect(bfs(walkable, DOOR_CELL, { x: Math.floor(c.gx), y: Math.floor(c.gy) })).not.toBeNull()
      }
    })
    expect(STANDING.length).toBe(6)
    const seatCells = new Set(TABLES.flatMap((_, table) => Array.from({ length: MEETING_SEATS }, (_, k) => cell((SPOTS[meetingSpot(table, k)] as (typeof SPOTS)[number]).at))))
    for (const t of TABLES) for (const d of STANDING) {
      const c = cell({ gx: t.gx + d.dx, gy: t.gy + d.dy })
      expect(tableCells.has(c)).toBe(false)
      expect(seatCells.has(c)).toBe(false)
    }
  })
  test('the head sits at the west end, the others face the table', () => {
    const head = SPOTS[meetingSpot(0, 0)] as (typeof SPOTS)[number]
    const t = TABLES[0] as (typeof TABLES)[number]
    expect(head.at.gx).toBeLessThan(t.gx)
    expect(head.flip).toBe(false)
    const north = SPOTS[meetingSpot(0, 1)] as (typeof SPOTS)[number]
    expect(north.at.gy).toBeLessThan(t.gy)
    expect(north.flip).toBe(true)
    const south = SPOTS[meetingSpot(0, 3)] as (typeof SPOTS)[number]
    expect(south.at.gy).toBeGreaterThan(t.gy + 1)
    expect(south.back).toBe(true)
  })
})
