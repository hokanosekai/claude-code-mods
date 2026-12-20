// Which way an avatar looks. Pure: the sprite is drawn from the front or from behind, and mirrored for left and right.
import type { GridPt } from './layout'
import { SPOTS } from './spots'

export type Facing = { flip: boolean; back: boolean }
type Mover = { pos: GridPt; path: GridPt[]; spot: number | null }

// Screen x is gx - gy and screen y is gx + gy. Walking, it faces where it goes: left on the screen mirrors, towards the back walls (screen y decreasing) shows its back.
// Standing at a spot, it faces the furniture: the bookshelf, the windows and the whiteboard are on the back walls, the coffee machine is seen from the front.
export function facingOf(w: Mover): Facing {
  const next = w.path[0]
  if (next !== undefined) {
    const dx = next.gx - w.pos.gx
    const dy = next.gy - w.pos.gy
    return { flip: dx - dy < 0, back: dx + dy < 0 }
  }
  if (w.spot !== null) {
    const s = SPOTS[w.spot] as (typeof SPOTS)[number]
    return { flip: s.flip, back: s.back ?? s.kind !== 'coffee' }
  }
  return { flip: false, back: false }
}
