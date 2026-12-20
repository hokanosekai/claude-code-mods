// 2:1 isometric projection, tiles of 24x12 px at zoom 1.
export const HALF_W = 12
export const HALF_H = 6

export type Pt = { x: number; y: number }

export function toScreen(gx: number, gy: number, z: number, o: Pt): Pt {
  return { x: o.x + (gx - gy) * HALF_W, y: o.y + (gx + gy) * HALF_H - z }
}

export function toGrid(x: number, y: number, o: Pt): { gx: number; gy: number } {
  const u = (x - o.x) / HALF_W
  const v = (y - o.y) / HALF_H
  return { gx: (u + v) / 2, gy: (v - u) / 2 }
}

export function fitScale(viewW: number, viewH: number, roomW: number, roomH: number): number {
  return Math.max(2, Math.min(4, Math.floor(Math.min(viewW / roomW, viewH / roomH))))
}
