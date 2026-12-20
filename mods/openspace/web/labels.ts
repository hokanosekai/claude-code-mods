// Which name tags and task bubbles show. Pure: the page keeps the hover, the selection and the Alt key and asks here.
import type { Status } from '../shared/wire'

export type Tag = { key: string; kind: 'session' | 'agent'; pid: number; status: Status }
export type LabelCtx = { selected: number | null; hover: { key: string; kind: 'session' | 'agent'; pid: number } | null; alt: boolean }

// A session's tag shows while the pointer is on its avatar, while it is the selected one, while it waits for permission, and for everyone while Alt is held.
// Its subagents follow it (their task bubble too), and a subagent under the pointer shows its own, bubble included.
export function labelVisible(t: Tag, c: LabelCtx): boolean {
  if (c.alt || t.status === 'waiting_perm' || t.pid === c.selected) return true
  if (c.hover === null) return false
  if (c.hover.key === t.key) return true
  return t.kind === 'agent' && c.hover.kind === 'session' && c.hover.pid === t.pid
}

type Box = { x: number; y: number; w: number; h: number }
// The topmost avatar under a point of the canvas (the last drawn wins), in canvas pixels.
export function pickHit<T extends { box: Box }>(hits: readonly T[], x: number, y: number): T | undefined {
  for (let i = hits.length - 1; i >= 0; i--) {
    const b = (hits[i] as T).box
    if (x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h) return hits[i]
  }
  return undefined
}
