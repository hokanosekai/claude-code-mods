// Frame-wide light: the room tint of the day cycle, and the small glows of the night (monitors, lamps).
import type { Painter } from './sprites'

// Multiplies every painted pixel. Skipped at full daylight.
export function tint(p: Painter, mul: readonly [number, number, number]): void {
  const [r, g, b] = mul
  if (r === 1 && g === 1 && b === 1) return
  const d = p.data
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] === 0) continue
    d[i] = (d[i] as number) * r
    d[i + 1] = (d[i + 1] as number) * g
    d[i + 2] = (d[i + 2] as number) * b
  }
}

// A soft ellipse of light: the colour blended in at alpha a in the core, half of it on the rim.
export function glow(p: Painter, cx: number, cy: number, rx: number, ry: number, color: string, a: number): void {
  const old = p.alpha
  for (let dy = -Math.ceil(ry); dy <= Math.ceil(ry); dy++) {
    for (let dx = -Math.ceil(rx); dx <= Math.ceil(rx); dx++) {
      const n = (dx / rx) ** 2 + (dy / ry) ** 2
      if (n > 1) continue
      p.alpha = n < 0.45 ? a : a / 2
      p.px(Math.round(cx) + dx, Math.round(cy) + dy, color)
    }
  }
  p.alpha = old
}
