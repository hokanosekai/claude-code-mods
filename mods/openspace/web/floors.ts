// Which floor the page shows, and the slabs of the mini building. Pure: floors and views in, states out.
import { MAX_SESSIONS, type FloorInfo, type SessionView } from '../shared/wire'

export const FLOOR_KEY = 'openspace.floor'
export const FAIL_ALERT_MS = 10_000 // a failed tool call keeps its slab orange this long
export const SLIDE_MS = 300

// The page views a floor by its repo (null is the shared floor 0): floor numbers shift when a lower floor dissolves, a repo does not.
// The stored value is the JSON of the repo, so a legacy bare number is never taken for one.
export const viewKey = (repo: string | null): string => JSON.stringify(repo)

// The stored repo when it still has a floor, else the shared floor.
export function repoChoice(stored: string | null, floors: readonly FloorInfo[]): string | null {
  if (stored === null) return null
  let v: unknown
  try {
    v = JSON.parse(stored)
  } catch {
    return null
  }
  return typeof v === 'string' && floors.some((f) => f.repo === v) ? v : null
}

export const repoOfFloor = (n: number, floors: readonly FloorInfo[]): string | null => floors.find((f) => f.n === n)?.repo ?? null

// The viewed repo mapped to its current floor number; a repo with no floor any more is the shared floor (a live fallback: nothing is stored).
export function resolveView(repo: string | null, floors: readonly FloorInfo[]): { repo: string | null; n: number } {
  const f = repo === null ? undefined : floors.find((x) => x.repo === repo)
  return f ? { repo, n: f.n } : { repo: null, n: 0 }
}

// The last floor known per pid, kept after `removed` so its last plane keeps it. Capped at the daemon's session count: the oldest go first.
export class FloorMemory {
  private m = new Map<number, number>()
  constructor(private max = MAX_SESSIONS) {}
  get size(): number {
    return this.m.size
  }
  get(pid: number): number | undefined {
    return this.m.get(pid)
  }
  remember(s: Pick<SessionView, 'pid' | 'floor'>): void {
    this.m.delete(s.pid)
    this.m.set(s.pid, s.floor)
    if (this.m.size > this.max) this.m.delete(this.m.keys().next().value as number)
  }
  // A fresh snapshot: only its sessions are known.
  rebuild(list: Iterable<Pick<SessionView, 'pid' | 'floor'>>): void {
    this.m.clear()
    for (const s of list) this.remember(s)
  }
}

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
