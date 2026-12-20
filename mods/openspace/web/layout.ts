// The room: 13x13 cells, 12 desks in 4 rows of 3, a door on the left wall, decor along the walls.
import { SEATS } from '../shared/wire'
import type { Pt } from './iso'

export const RW = 13
export const RD = 13
export const WALL = 46
export const ORIGIN: Pt = { x: RD * 12 + 8, y: WALL + 14 }
export const CANVAS_W = (RW + RD) * 12 + 16
export const CANVAS_H = ORIGIN.y + (RW + RD) * 6 + 14
export const DOOR_CELL = { x: 0, y: 10 }
export const DOOR_POS = { gx: 0.5, gy: 10.5 }

export type GridPt = { gx: number; gy: number }
export type Desk = { gx: number; gy: number }

export const DESKS: Desk[] = Array.from({ length: SEATS }, (_, i) => ({ gx: 2 + 4 * (i % 3), gy: 2 + 3 * Math.floor(i / 3) }))

export function seatSpots(seat: number): { desk: Desk; stand: GridPt; agents: GridPt[] } {
  const d = DESKS[seat]
  return {
    desk: d,
    stand: { gx: d.gx + 0.35, gy: d.gy - 0.45 },
    agents: [
      { gx: d.gx + 2.45, gy: d.gy + 0.05 },
      { gx: d.gx + 2.4, gy: d.gy + 1.1 },
      { gx: d.gx + 2.45, gy: d.gy - 0.9 },
    ],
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
