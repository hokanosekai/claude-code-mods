// Which floor the page shows, and the slabs of the mini building. Pure: floors and views in, states out.
import type { FloorInfo, SessionView } from '../shared/wire'

export const FLOOR_KEY = 'openspace.floor'
export const FAIL_ALERT_MS = 10_000 // a failed tool call keeps its slab orange this long
export const SLIDE_MS = 300

// The stored floor when it still exists, else the shared floor.
export function floorChoice(stored: string | null, floors: readonly FloorInfo[]): number {
  const n = stored === null ? Number.NaN : Number(stored)
  return Number.isInteger(n) && floors.some((f) => f.n === n) ? n : 0
}

// The viewed floor while it still exists, else the shared floor (a live fallback: nothing is stored).
export const resolveFloor = (cur: number, floors: readonly FloorInfo[]): number => (floors.some((f) => f.n === cur) ? cur : 0)

// The floors of the two ends of a plane flight, from the last floor known for each pid (a session that just left is no more in the live list).
export function flightFloors(from: number, to: number | null, floorOf: (pid: number) => number | undefined): [number, number] {
  const ff = floorOf(from) ?? 0
  return [ff, to === null ? ff : floorOf(to) ?? ff]
}

// PageUp is one floor up, PageDown one down, never past the ends.
export function stepFloor(cur: number, floors: readonly FloorInfo[], dir: 1 | -1): number {
  const ns = floors.map((f) => f.n).sort((a, b) => a - b)
  const i = ns.indexOf(cur)
  if (i < 0) return 0
  return ns[Math.min(ns.length - 1, Math.max(0, i + dir))] as number
}

export type Slab = { n: number; repo: string | null; count: number; current: boolean; alert: boolean }

// One slab per floor, the top floor first. A slab is in alert while a session of that floor waits on a permission or just had a failed tool call.
export function slabsOf(floors: readonly FloorInfo[], sessions: Iterable<Pick<SessionView, 'floor' | 'status' | 'lastToolFailedAt'>>, current: number, now: number): Slab[] {
  const alert = new Set<number>()
  for (const s of sessions) if (s.status === 'waiting_perm' || (s.lastToolFailedAt !== null && now - s.lastToolFailedAt < FAIL_ALERT_MS)) alert.add(s.floor)
  return [...floors].sort((a, b) => b.n - a.n).map((f) => ({ n: f.n, repo: f.repo, count: f.count, current: f.n === current, alert: alert.has(f.n) }))
}

export const slabTitle = (s: Pick<Slab, 'repo' | 'count'>): string => `${s.repo ?? 'shared floor'} · ${s.count} session${s.count === 1 ? '' : 's'}`

// dir +1 when the viewer goes up (the new floor comes in from below), -1 when it goes down.
export const slideFrames = (dir: 1 | -1): { transform: string; opacity: number }[] => [
  { transform: `translateY(${dir * 14}%)`, opacity: 0.2 },
  { transform: 'none', opacity: 1 },
]
