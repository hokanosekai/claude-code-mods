// Floors: a repo with two or more live sessions gets its own floor above the shared floor 0. Sessions in, floors out; the only side effect is the `born` map it is given.
import type { FloorInfo } from '../shared/wire'

export type FloorSession = { repo: string; cwdName: string; arrivedAt: number; stale: boolean }
export type Floor = { n: number; repo: string | null }

export const repoKey = (s: Pick<FloorSession, 'repo' | 'cwdName'>): string => s.repo || s.cwdName

// Repo floors are ordered by their birth (the arrival of the session that made the repo reach two live ones) and numbered 1..N with no gap.
// `born` is the daemon's memory of births: filled when a repo reaches two live sessions, dropped when it falls under two, so a floor keeps its place while its repo lives.
export function floorsOf(sessions: Iterable<FloorSession>, born: Map<string, number> = new Map()): Floor[] {
  const arrivals = new Map<string, number[]>()
  for (const s of sessions) {
    const k = repoKey(s)
    if (s.stale || k === '') continue
    const list = arrivals.get(k)
    if (list) list.push(s.arrivedAt)
    else arrivals.set(k, [s.arrivedAt])
  }
  for (const repo of [...born.keys()]) if ((arrivals.get(repo)?.length ?? 0) < 2) born.delete(repo)
  for (const [repo, at] of arrivals) if (at.length >= 2 && !born.has(repo)) born.set(repo, at.sort((a, b) => a - b)[1] as number)
  const repos = [...born].sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1))
  return [{ n: 0, repo: null }, ...repos.map(([repo], i) => ({ n: i + 1, repo }))]
}

// A stale session sits on its repo floor when there is one, else on floor 0.
export function floorFor(floors: readonly Floor[], s: Pick<FloorSession, 'repo' | 'cwdName'>): number {
  const k = repoKey(s)
  return k === '' ? 0 : (floors.find((f) => f.repo === k)?.n ?? 0)
}

export function floorInfos(floors: readonly Floor[], sessions: Iterable<FloorSession>): FloorInfo[] {
  const count = new Map<number, number>()
  for (const s of sessions) {
    const n = floorFor(floors, s)
    count.set(n, (count.get(n) ?? 0) + 1)
  }
  return floors.map((f) => ({ n: f.n, repo: f.repo, count: count.get(f.n) ?? 0 }))
}
