// Drop shadows: an ellipse of darkened floor under every avatar, desk, plant, bookshelf and machine. The furniture's are baked into a mask once (they never move) and
// applied each frame after the rugs, so a rug does not cover them; an avatar's follows it.
import { toGrid, toScreen } from './iso'
import { CANVAS_H, CANVAS_W, DESKS, ORIGIN, RD, RW, TABLES } from './layout'
import type { Painter } from './sprites'

type Foot = { gx: number; gy: number; w: number; d: number }
// Floor footprints, the same places as desk() and DECOR in sprites.ts. The whiteboard, the door and the windows hang on walls: no shadow.
export const FOOTPRINTS: Foot[] = [
  ...DESKS.map((d) => ({ gx: d.gx, gy: d.gy, w: 2, d: 0.95 })),
  { gx: 0.05, gy: 0.1, w: 0.55, d: 1.8 }, // bookshelf
  { gx: 14.1, gy: 0.15, w: 1.2, d: 0.7 }, // coffee machine
  { gx: 12.2, gy: 0.3, w: 0.6, d: 0.6 }, // plants
  { gx: 4.2, gy: 0.25, w: 0.6, d: 0.6 },
  { gx: 0.25, gy: 12.2, w: 0.6, d: 0.6 },
]

// The meeting tables: a repo floor shows the first one only, so they are added by count.
export const TABLE_FOOTPRINTS: Foot[] = TABLES.map((t) => ({ gx: t.gx, gy: t.gy, w: 2, d: 1 }))

export function onFloor(x: number, y: number): boolean {
  const g = toGrid(x, y, ORIGIN)
  return g.gx >= 0 && g.gx < RW && g.gy >= 0 && g.gy < RD
}

export type Mask = { idx: Int32Array; val: Uint8Array } // pixel indexes and coverage: 255 inside, 128 on the rim
export const FULL = 255
export const RIM = 128

export function buildMask(w = CANVAS_W, h = CANVAS_H, tables = 0): Mask {
  const cover = new Map<number, number>()
  for (const f of [...FOOTPRINTS, ...TABLE_FOOTPRINTS.slice(0, tables)]) {
    // the light comes from the back left: the shadow slips a little towards the viewer
    const c = toScreen(f.gx + f.w / 2 + 0.2, f.gy + f.d / 2 + 0.2, 0, ORIGIN)
    const rx = (f.w + f.d) * 5.5 + 2
    const ry = rx / 2
    for (let y = Math.floor(c.y - ry); y <= Math.ceil(c.y + ry); y++) {
      for (let x = Math.floor(c.x - rx); x <= Math.ceil(c.x + rx); x++) {
        if (x < 0 || y < 0 || x >= w || y >= h || !onFloor(x, y)) continue
        const n = ((x - c.x) / rx) ** 2 + ((y - c.y) / ry) ** 2
        if (n > 1) continue
        const i = y * w + x
        cover.set(i, Math.max(cover.get(i) ?? 0, n < 0.45 ? FULL : RIM))
      }
    }
  }
  const idx = Int32Array.from([...cover.keys()].sort((a, b) => a - b))
  return { idx, val: Uint8Array.from(idx, (i) => cover.get(i) as number) }
}

export const SHADE = 0.78 // what is left of the floor's brightness under a full shadow

export function applyMask(p: Painter, m: Mask, shade = SHADE): void {
  const d = p.data
  const rim = 1 - (1 - shade) / 2
  for (let j = 0; j < m.idx.length; j++) {
    const i = (m.idx[j] as number) * 4
    if (d[i + 3] === 0) continue
    const k = m.val[j] === FULL ? shade : rim
    d[i] = (d[i] as number) * k
    d[i + 1] = (d[i + 1] as number) * k
    d[i + 2] = (d[i + 2] as number) * k
  }
}

// A moving shadow, centred on the feet: an ellipse, darker in its core, kept on the floor.
export function avatarShadow(p: Painter, x: number, y: number, rx: number, ry: number, shade = SHADE): void {
  const rim = 1 - (1 - shade) / 2
  for (let dy = -Math.ceil(ry); dy <= Math.ceil(ry); dy++) {
    for (let dx = -Math.ceil(rx); dx <= Math.ceil(rx); dx++) {
      const n = (dx / rx) ** 2 + (dy / ry) ** 2
      if (n > 1) continue
      const px = Math.round(x) + dx, py = Math.round(y) + dy
      if (onFloor(px, py)) p.dim(px, py, n < 0.45 ? shade : rim)
    }
  }
}
