// Floors: a repo with two or more live sessions gets its own floor above the shared floor 0. Pure: sessions in, floors out.
import type { FloorInfo } from '../shared/wire'

export type FloorSession = { repo: string; cwdName: string; arrivedAt: number; stale: boolean }
export type Floor = { n: number; repo: string | null }

export const repoKey = (s: Pick<FloorSession, 'repo' | 'cwdName'>): string => s.repo || s.cwdName

// Repo floors are ordered by the arrival of the second live session of their repo and numbered 1..N with no gap.
export function floorsOf(sessions: Iterable<FloorSession>): Floor[] {
  const arrivals = new Map<string, number[]>()
  for (const s of sessions) {
    const k = repoKey(s)
    if (s.stale || k === '') continue
    const list = arrivals.get(k)
    if (list) list.push(s.arrivedAt)
    else arrivals.set(k, [s.arrivedAt])
  }
  const repos = [...arrivals]
    .filter(([, at]) => at.length >= 2)
    .map(([repo, at]) => ({ repo, second: at.sort((a, b) => a - b)[1] as number }))
    .sort((a, b) => a.second - b.second || (a.repo < b.repo ? -1 : 1))
  return [{ n: 0, repo: null }, ...repos.map((r, i) => ({ n: i + 1, repo: r.repo }))]
}

// A stale session sits on its repo floor when there is one, else on floor 0.
export function floorOf(floors: readonly Floor[], s: Pick<FloorSession, 'repo' | 'cwdName'>): number {
  const k = repoKey(s)
  return k === '' ? 0 : (floors.find((f) => f.repo === k)?.n ?? 0)
}

export function floorInfos(floors: readonly Floor[], sessions: Iterable<FloorSession>): FloorInfo[] {
  const count = new Map<number, number>()
  for (const s of sessions) {
    const n = floorOf(floors, s)
    count.set(n, (count.get(n) ?? 0) + 1)
  }
  return floors.map((f) => ({ n: f.n, repo: f.repo, count: count.get(f.n) ?? 0 }))
}
