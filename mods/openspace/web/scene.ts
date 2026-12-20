// Who is where in the room: avatars walking to their seat or to the door, paper planes in flight.
import type { SessionView } from '../shared/wire'
import { DOOR_POS, seatSpots, walkable, type GridPt } from './layout'
import { bfs } from './path'

export const SPEED = 2.5 // cells per second
export const FLIGHT_MS = 1500

export type Actor = { pid: number; pos: GridPt; path: GridPt[]; target: GridPt; leaving: boolean }
export type PlaneFlight = { from: GridPt; to: GridPt; t0: number }

const cellOf = (p: GridPt) => ({ x: Math.floor(p.gx), y: Math.floor(p.gy) })
const same = (a: GridPt, b: GridPt) => a.gx === b.gx && a.gy === b.gy

export function route(from: GridPt, to: GridPt): GridPt[] {
  const cells = bfs(walkable, cellOf(from), cellOf(to))
  if (!cells) return [{ ...to }]
  const pts = cells.slice(1).map((c) => ({ gx: c.x + 0.5, gy: c.y + 0.5 }))
  pts.pop()
  pts.push({ ...to })
  return pts
}

export class Scene {
  actors = new Map<number, Actor>()
  flights: PlaneFlight[] = []

  sync(sessions: Iterable<SessionView>, instant = false): void {
    const seen = new Set<number>()
    for (const s of sessions) {
      if (s.seat === null) continue
      seen.add(s.pid)
      const spot = seatSpots(s.seat).stand
      const a = this.actors.get(s.pid)
      if (!a) {
        this.actors.set(s.pid, instant
          ? { pid: s.pid, pos: { ...spot }, path: [], target: spot, leaving: false }
          : { pid: s.pid, pos: { ...DOOR_POS }, path: route(DOOR_POS, spot), target: spot, leaving: false })
      } else if (a.leaving || !same(a.target, spot)) {
        a.leaving = false
        a.target = spot
        a.path = route(a.pos, spot)
      }
    }
    for (const a of this.actors.values()) {
      if (!seen.has(a.pid) && !a.leaving) {
        a.leaving = true
        a.target = DOOR_POS
        a.path = route(a.pos, DOOR_POS)
      }
    }
  }

  step(dtMs: number): void {
    const d = (SPEED * dtMs) / 1000
    for (const a of [...this.actors.values()]) {
      let left = d
      while (left > 0 && a.path.length > 0) {
        const t = a.path[0]
        const dx = t.gx - a.pos.gx
        const dy = t.gy - a.pos.gy
        const dist = Math.hypot(dx, dy)
        if (dist <= left) {
          a.pos = { ...t }
          a.path.shift()
          left -= dist
        } else {
          a.pos = { gx: a.pos.gx + (dx / dist) * left, gy: a.pos.gy + (dy / dist) * left }
          left = 0
        }
      }
      if (a.leaving && a.path.length === 0) this.actors.delete(a.pid)
    }
  }

  addFlight(from: GridPt, to: GridPt, now: number): void {
    this.flights.push({ from: { ...from }, to: { ...to }, t0: now })
  }

  prune(now: number): void {
    this.flights = this.flights.filter((f) => now - f.t0 <= FLIGHT_MS)
  }
}
