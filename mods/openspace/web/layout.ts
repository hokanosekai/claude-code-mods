// The room: 16x13 cells, 16 desks in four islands of 2 by 2, a door on the left wall, decor along the walls.
import { islandOf, ISLAND_SIZE, SEATS } from '../shared/wire'
import type { Pt } from './iso'

export const RW = 16
export const RD = 13
export const WALL = 46
export const ORIGIN: Pt = { x: RD * 12 + 8, y: WALL + 14 }
export const CANVAS_W = (RW + RD) * 12 + 16
export const CANVAS_H = ORIGIN.y + (RW + RD) * 6 + 14
export const DOOR_CELL = { x: 0, y: 10 }
export const DOOR_POS = { gx: 0.5, gy: 10.5 }

export type GridPt = { gx: number; gy: number }
export type Desk = { gx: number; gy: number }

// Top-left desk of each island: 0 and 1 on the back row, 2 and 3 in front.
export const ISLAND_ORIGINS: Desk[] = [{ gx: 3, gy: 2 }, { gx: 10, gy: 2 }, { gx: 3, gy: 8 }, { gx: 10, gy: 8 }]

export const DESKS: Desk[] = Array.from({ length: SEATS }, (_, i) => {
  const o = ISLAND_ORIGINS[islandOf(i)] as Desk
  const j = i % ISLAND_SIZE
  return { gx: o.gx + (j % 2) * 2, gy: o.gy + Math.floor(j / 2) * 3 }
})

// The actor stands behind its desk. A subagent stands beside it, on the island's outer side: left of the left desks, right of the right ones.
export function seatSpots(seat: number): { desk: Desk; stand: GridPt; agents: GridPt[] } {
  const d = DESKS[seat] as Desk
  const x = seat % 2 === 1 ? d.gx + 2.45 : d.gx - 0.55
  return {
    desk: d,
    stand: { gx: d.gx + 0.35, gy: d.gy - 0.45 },
    agents: [0.05, 0.95, 1.85].map((dy) => ({ gx: x, gy: d.gy + dy })),
  }
}

const BLOCKED = new Set<string>(['0,0', '0,1', '9,0', '10,0', '12,0', '4,0', '0,12'])
for (const d of DESKS) {
  BLOCKED.add(`${d.gx},${d.gy}`)
  BLOCKED.add(`${d.gx + 1},${d.gy}`)
}

export function walkable(x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < RW && y < RD && !BLOCKED.has(`${x},${y}`)
}
