// Keeps task bubbles off the name tags and off each other. Pure: rectangles in, offsets out.
export type Rect = { x: number; y: number; w: number; h: number }

const hit = (a: Rect, b: Rect): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

export const MAX_LIFT = 3

// For each bubble, in order: how far up (px, a multiple of its height) it must move to be clear of every tag and
// every bubble placed before it, trying up to MAX_LIFT steps; null when no step is clear (hide it for this frame).
export function placeBubbles(tags: readonly Rect[], bubbles: readonly Rect[]): (number | null)[] {
  const placed: Rect[] = []
  return bubbles.map((b) => {
    for (let step = 0; step <= MAX_LIFT; step++) {
      const r = { x: b.x, y: b.y - step * b.h, w: b.w, h: b.h }
      if (tags.some((t) => hit(r, t)) || placed.some((p) => hit(r, p))) continue
      placed.push(r)
      return step * b.h
    }
    return null
  })
}
