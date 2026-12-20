// Where an actor goes for a kind of work: cells near furniture, each facing it. A spot is never a desk cell.
import { TABLES, type GridPt } from './layout'

export type SpotKind = 'read' | 'web' | 'plan' | 'coffee' | 'meeting'
export type Place = 'desk' | SpotKind
// back overrides the default (the back to the room at the back walls, the front at the coffee machine); table and seat only on meeting seats
export type Spot = { kind: SpotKind; at: GridPt; flip: boolean; back?: boolean; table?: number; seat?: number }

export const SPOTS: Spot[] = [
  // bookshelf, left wall
  { kind: 'read', at: { gx: 1.5, gy: 0.6 }, flip: true },
  { kind: 'read', at: { gx: 1.5, gy: 1.5 }, flip: true },
  { kind: 'read', at: { gx: 1.5, gy: 2.5 }, flip: true },
  // windows, right wall
  { kind: 'web', at: { gx: 4.5, gy: 1.2 }, flip: false },
  { kind: 'web', at: { gx: 6.5, gy: 1.2 }, flip: false },
  { kind: 'web', at: { gx: 7.5, gy: 1.2 }, flip: false },
  { kind: 'web', at: { gx: 8.5, gy: 1.2 }, flip: false },
  // whiteboard, left wall
  { kind: 'plan', at: { gx: 1.5, gy: 5.5 }, flip: true },
  { kind: 'plan', at: { gx: 1.5, gy: 6.5 }, flip: true },
  { kind: 'plan', at: { gx: 1.5, gy: 7.5 }, flip: true },
  { kind: 'plan', at: { gx: 1.5, gy: 8.5 }, flip: true },
  // coffee machine, right wall
  { kind: 'coffee', at: { gx: 13.5, gy: 1.3 }, flip: false },
  { kind: 'coffee', at: { gx: 14.5, gy: 1.3 }, flip: false },
  { kind: 'coffee', at: { gx: 15.5, gy: 1.3 }, flip: false },
  { kind: 'coffee', at: { gx: 15.5, gy: 2.4 }, flip: false },
  { kind: 'coffee', at: { gx: 15.5, gy: 3.4 }, flip: false },
]

// Six seats around each table, seat 0 at the head (west end), two on each long side, one at the east end. All face the table.
export const MEETING_SEATS = 6
const AROUND: { dx: number; dy: number; flip: boolean; back: boolean }[] = [
  { dx: -0.5, dy: 0.5, flip: false, back: false }, // head
  { dx: 0.5, dy: -0.5, flip: true, back: false }, { dx: 1.5, dy: -0.5, flip: true, back: false }, // north side
  { dx: 0.5, dy: 1.5, flip: false, back: true }, { dx: 1.5, dy: 1.5, flip: false, back: true }, // south side
  { dx: 2.5, dy: 0.5, flip: true, back: true }, // east end
]
TABLES.forEach((t, table) => AROUND.forEach((a, seat) => SPOTS.push({ kind: 'meeting', at: { gx: t.gx + a.dx, gy: t.gy + a.dy }, flip: a.flip, back: a.back, table, seat })))

// Cells around a table for the participants that have no seat, as offsets from the table origin.
export const STANDING: { dx: number; dy: number }[] = [
  { dx: -1.5, dy: 0.5 }, { dx: -0.5, dy: -1.5 }, { dx: -0.5, dy: 2.5 }, { dx: 2.5, dy: -1.5 }, { dx: 2.5, dy: 2.5 }, { dx: 3.5, dy: 0.5 },
]

// The index in SPOTS of a seat of a table.
export function meetingSpot(table: number, seat: number): number {
  const i = SPOTS.findIndex((s) => s.kind === 'meeting' && s.table === table && s.seat === seat)
  if (i < 0) throw new Error(`no meeting seat ${table}/${seat}`)
  return i
}
