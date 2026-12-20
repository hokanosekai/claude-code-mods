// When an actor leaves its desk for a kind of work and when it comes back. Pure: the clock is an argument.
import type { ToolKind } from '../shared/tools'

export const HOLD_MS = 2000 // the same kind must hold this long, counted from its first call, before the actor leaves
export const BACK_MS = 5000 // no tool of the settled kind for this long: back to the desk
export const GAP_MS = 4000 // real calls last ~0.5 s with model gaps of up to a few seconds between them; a gap this short keeps the hold

type Kind = Exclude<ToolKind, 'desk'>
export type Settled = 'desk' | Kind

export class Hysteresis {
  settled: Settled = 'desk'
  private cand: Kind | null = null
  private candSince = 0
  private candSeen = 0
  private calls = 0 // calls of the candidate kind: a new call is the kind seen after a gap
  private continuous = true // the candidate kind has been seen on every observation since it began
  private seen = 0 // last time a tool of the settled kind was running
  private inCall = false

  // kind: the kind of the tool running now, null when none. Returns the place the actor should be at.
  observe(kind: ToolKind | null, now: number): Settled {
    const k: Kind | null = kind === null || kind === 'desk' ? null : kind
    if (k !== null) {
      if (k !== this.cand) {
        this.cand = k
        this.candSince = now
        this.calls = 0
        this.continuous = true
        this.inCall = false
      }
      if (!this.inCall) this.calls++
      this.inCall = true
      this.candSeen = now
      if (k === this.settled) this.seen = now
      else if (now - this.candSince >= HOLD_MS && (this.calls >= 2 || this.continuous)) {
        this.settled = k
        this.seen = now
      }
    } else {
      if (this.inCall) this.continuous = false
      this.inCall = false
      if (this.cand !== null && now - this.candSeen > GAP_MS) this.cand = null
    }
    if (this.settled !== 'desk' && now - this.seen >= BACK_MS) {
      this.settled = 'desk'
      this.cand = null
    }
    return this.settled
  }
}
