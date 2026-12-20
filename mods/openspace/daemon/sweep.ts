// Liveness: a dead pid leaves at once, a silent live one turns stale and leaves later. The daemon's clock decides.
import { noEffects, PAIR_MS, relayout, remove, resolveTo, type Effects, type State } from './reduce'

export const STALE_MS = 60_000
export const GONE_MS = 10 * 60_000
export const LATE_MS = 30_000

export type Alive = (pid: number) => boolean

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as { code?: string }).code === 'EPERM'
  }
}

export function sweep(state: State, now: number, lastSweep: number, alive: Alive, fx: Effects = noEffects()): Effects {
  if (now - lastSweep > LATE_MS) {
    for (const s of state.sessions.values()) {
      s.lastSeen = now
      if (s.stale) {
        s.stale = false
        s.staleSince = null
      }
      fx.changed.add(s.pid)
    }
    // a late sweep says nothing about the past: stale sends are dropped, not fired
    state.outbound = state.outbound.filter((o) => now - o.at <= PAIR_MS)
    relayout(state, fx)
    return fx
  }
  for (const s of [...state.sessions.values()]) {
    if (!alive(s.pid)) {
      remove(state, s.pid, fx)
      continue
    }
    if (!s.stale && now - s.lastSeen > STALE_MS) {
      s.stale = true
      s.staleSince = now
      fx.changed.add(s.pid)
    } else if (s.stale && s.staleSince !== null && now - s.staleSince > GONE_MS) remove(state, s.pid, fx)
  }
  relayout(state, fx)
  const keep: typeof state.outbound = []
  for (const o of state.outbound) {
    if (now - o.at > PAIR_MS) fx.flights.push({ from: o.from, to: resolveTo(state, o.from, o.to), at: now })
    else keep.push(o)
  }
  state.outbound = keep
  return fx
}
