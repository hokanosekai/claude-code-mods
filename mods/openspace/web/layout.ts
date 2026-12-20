// The room: 16x17 cells, 16 desks in four islands of 2 by 2, a door on the left wall, decor along the walls.
import { fnv1a } from '../shared/hash'
import { islandOf, ISLAND_SIZE, ISLANDS, SEATS } from '../shared/wire'
import type { Pt } from './iso'

export const RW = 16
export const RD = 17
export const WALL = 46
export const ORIGIN: Pt = { x: RD * 12 + 8, y: WALL + 14 }
export const CANVAS_W = (RW + RD) * 12 + 16
export const CANVAS_H = ORIGIN.y + (RW + RD) * 6 + 14
export const DOOR_CELL = { x: 0, y: 10 }
export const DOOR_POS = { gx: 0.5, gy: 10.5 }
// The lift is on the left wall below the door: avatars change floor through it. The meeting tables (2 by 1 cells, 6 seats each) sit in the strip at the front.
export const LIFT_POS = { gx: 0.5, gy: 13.5 }

export type GridPt = { gx: number; gy: number }
export type Desk = { gx: number; gy: number }
export const TABLES: GridPt[] = [{ gx: 4, gy: 14 }, { gx: 11, gy: 14 }]
export const tablesOn = (floor: number): number => (floor === 0 ? 2 : 1) // floor 0 shows both tables, a repo floor the first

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

const BLOCKED = new Set<string>(['0,0', '0,1', '14,0', '15,0', '12,0', '4,0', '0,12'])
for (const d of DESKS) {
  BLOCKED.add(`${d.gx},${d.gy}`)
  BLOCKED.add(`${d.gx + 1},${d.gy}`)
}
for (const t of TABLES) {
  BLOCKED.add(`${t.gx},${t.gy}`)
  BLOCKED.add(`${t.gx + 1},${t.gy}`)
}

export function walkable(x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < RW && y < RD && !BLOCKED.has(`${x},${y}`)
}

// The floor patch under each island, a little wider than its desks and the subagent spots.
export const ISLAND_RECTS = ISLAND_ORIGINS.map((o) => ({ x0: o.gx - 0.9, x1: o.gx + 4.9, y0: o.gy - 0.9, y1: o.gy + 4.2 }))

export const RUGS = ['#8a5cc4', '#c4685c', '#4f9d8a', '#d6a23c', '#5c86c4', '#b56a9a', '#7a9a3c', '#8a7a6a']
export const rugColor = (repo: string): string => RUGS[fnv1a(repo) % RUGS.length] as string

// Per island, the repo of the occupant who came first, null when nobody sits there.
export function rugRepos(sessions: Iterable<{ seat: number | null; arrivedAt: number; repo: string }>): (string | null)[] {
  const first: ({ at: number; repo: string } | null)[] = Array.from({ length: ISLANDS }, () => null)
  for (const s of sessions) {
    if (s.seat === null) continue
    const k = islandOf(s.seat)
    const cur = first[k]
    if (!cur || s.arrivedAt < cur.at) first[k] = { at: s.arrivedAt, repo: s.repo }
  }
  return first.map((f) => (f ? f.repo : null))
}
