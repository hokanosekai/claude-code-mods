// When an actor leaves its desk for a kind of work and when it comes back. Pure: the clock is an argument.
import type { ToolKind } from '../shared/tools'

export const HOLD_MS = 2000 // the same kind must hold this long before the actor leaves
export const BACK_MS = 3000 // no tool of the settled kind for this long: back to the desk
export const GAP_MS = 800 // the daemon clears the tool between two calls; a gap this short does not break a hold

type Kind = Exclude<ToolKind, 'desk'>
export type Settled = 'desk' | Kind

export class Hysteresis {
  settled: Settled = 'desk'
  private cand: Kind | null = null
  private candSince = 0
  private candSeen = 0
  private seen = 0 // last time a tool of the settled kind was running

  // kind: the kind of the tool running now, null when none. Returns the place the actor should be at.
  observe(kind: ToolKind | null, now: number): Settled {
    const k: Kind | null = kind === null || kind === 'desk' ? null : kind
    if (k !== null) {
      if (k !== this.cand) {
        this.cand = k
        this.candSince = now
      }
      this.candSeen = now
      if (k === this.settled) this.seen = now
      else if (now - this.candSince >= HOLD_MS) {
        this.settled = k
        this.seen = now
      }
    } else if (this.cand !== null && now - this.candSeen > GAP_MS) this.cand = null
    if (this.settled !== 'desk' && now - this.seen >= BACK_MS) this.settled = 'desk'
    return this.settled
  }
}
