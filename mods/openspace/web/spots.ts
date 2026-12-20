// Where an actor goes for a kind of work: cells near furniture, each facing it. A spot is never a desk cell.
import type { GridPt } from './layout'

export type SpotKind = 'read' | 'web' | 'plan' | 'coffee'
export type Place = 'desk' | SpotKind
export type Spot = { kind: SpotKind; at: GridPt; flip: boolean }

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
