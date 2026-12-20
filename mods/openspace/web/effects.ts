// Small effects, from transitions between two patches of a session: a sparkle when a turn ends, a smoke puff when a tool failed, confetti when a long turn ends.
// Pure state and timing here, drawing in drawEffect. One effect per avatar at a time, each under EFFECT_MS.
import type { SessionView } from '../shared/wire'
import type { Painter } from './sprites'

export type EffectKind = 'sparkle' | 'smoke' | 'confetti'
export const EFFECT_MS = 1400
export const LONG_TURN_MS = 10 * 60_000

export class Effects {
  private active = new Map<number, { kind: EffectKind; t0: number }>()
  private turnStart = new Map<number, number>() // monotonic ms (the frame clock) of the turns this page saw begin

  // prev is the view this page held before the patch, undefined for a session it had not seen: first sight triggers nothing.
  // now is the monotonic frame clock (performance.now): turn lengths and effect ages both use it, so a wall clock jump changes nothing.
  // A turn end and a new failure stamp in one patch: only one effect can show, the smoke wins.
  observe(prev: SessionView | undefined, next: SessionView, now: number): void {
    const pid = next.pid
    if (prev) {
      if (next.lastToolFailedAt !== null && next.lastToolFailedAt !== prev.lastToolFailedAt) {
        this.active.set(pid, { kind: 'smoke', t0: now })
      } else if (prev.status === 'working' && next.status === 'idle') {
        const start = this.turnStart.get(pid)
        this.active.set(pid, { kind: start !== undefined && now - start >= LONG_TURN_MS ? 'confetti' : 'sparkle', t0: now })
      }
    }
    if (next.status === 'idle') this.turnStart.delete(pid)
    else if (prev && prev.status === 'idle' && next.status !== 'stale') this.turnStart.set(pid, now)
  }

  // The running effect of an avatar and how far along it is, 0 to 1; null when none.
  of(pid: number, now: number): { kind: EffectKind; age: number } | null {
    const e = this.active.get(pid)
    if (!e) return null
    const age = (now - e.t0) / EFFECT_MS
    if (age >= 1 || age < 0) return null
    return { kind: e.kind, age }
  }

  // Drops the effects that ran out and, when given the pids still in the room, everything held for the ones that left.
  prune(now: number, keep?: ReadonlySet<number>): void {
    for (const [pid, e] of this.active) if (now - e.t0 >= EFFECT_MS || (keep && !keep.has(pid))) this.active.delete(pid)
    if (keep) for (const pid of this.turnStart.keys()) if (!keep.has(pid)) this.turnStart.delete(pid)
  }

  forget(pid: number): void {
    this.active.delete(pid)
    this.turnStart.delete(pid)
  }
}

const CONFETTI = ['#ff5c5c', '#ffd84a', '#5cd6ff', '#7dff9a', '#ff9af0', '#ffffff']
const STARS: readonly (readonly [number, number])[] = [[-6, -2], [5, -6], [0, -9], [8, 0], [-8, -8]]
const ARMS: readonly (readonly [number, number])[] = [[-1, 0], [1, 0], [0, -1], [0, 1]]

// (x, y) is where it happens: the top of the head for a sparkle or confetti, the top of the monitor for smoke.
export function drawEffect(p: Painter, kind: EffectKind, age: number, x: number, y: number): void {
  if (kind === 'sparkle') {
    for (let i = 0; i < STARS.length; i++) {
      if ((age * 6 + i * 0.7) % 1 > 0.7) continue // twinkle
      const st = STARS[i] as readonly [number, number]
      const sx = x + st[0], sy = y + st[1] - Math.round(age * 6)
      p.alpha = 1 - age * 0.6
      p.px(sx, sy, '#ffffff')
      for (let k = 0; k < ARMS.length; k++) { const a = ARMS[k] as readonly [number, number]; p.px(sx + a[0], sy + a[1], '#ffe45c') }
    }
    p.alpha = 1
  } else if (kind === 'smoke') {
    for (let i = 0; i < 3; i++) {
      const a = age - i * 0.12
      if (a <= 0 || a >= 1) continue
      const r = 1 + Math.round(a * 3), cx = x + (i - 1) * 2 + Math.round(Math.sin(a * 6 + i) * 1.5), cy = y - Math.round(a * 14)
      p.alpha = 0.85 * (1 - a)
      for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if (dx * dx + dy * dy <= r * r + 1) p.px(cx + dx, cy + dy, i === 1 ? '#8d8d9a' : '#b8b8c4')
    }
    p.alpha = 1
  } else {
    for (let i = 0; i < 14; i++) {
      const vx = ((i * 7) % 15) - 7, vy = -8 - ((i * 5) % 7)
      const px = x + Math.round(vx * age * 1.4), py = y + Math.round(vy * age * 2.2 + 16 * age * age)
      p.alpha = 1 - age * age
      p.px(px, py, CONFETTI[i % CONFETTI.length] as string)
      if (i % 2 === 0) p.px(px + 1, py, CONFETTI[(i + 2) % CONFETTI.length] as string)
    }
    p.alpha = 1
  }
}
