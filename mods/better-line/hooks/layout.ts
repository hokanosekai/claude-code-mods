// The line as data: segments made of parts, and what drops first when the terminal is narrow.

export type Part = { id?: string; text: string; color?: string; dim?: boolean; drop?: number }
export type Segment = { id: string; drop?: number; parts: Part[] }

export const SEPARATOR = '   '

// Drop steps, applied in this order while the line is wider than the terminal.
// Context and branch carry no step: they never drop.
export const DROP = { week: 1, cost: 2, effort: 3, repoName: 4, eta: 5, fiveHourReset: 6 } as const
const LAST_STEP = Math.max(...Object.values(DROP))

export function segmentText(s: Segment): string {
  return s.parts.map(p => p.text).join('')
}

export function lineText(segments: Segment[]): string {
  return segments.map(segmentText).join(SEPARATOR)
}

// Characters, not cells: the glyphs are single width on the terminals this targets.
export function lineWidth(segments: Segment[]): number {
  return [...lineText(segments)].length
}

export function fit(segments: Segment[], columns: number): Segment[] {
  let kept = segments
  for (let step = 1; step <= LAST_STEP && lineWidth(kept) > columns; step++) {
    kept = kept
      .filter(s => s.drop !== step)
      .map(s => ({ ...s, parts: s.parts.filter(p => p.drop !== step) }))
      .filter(s => s.parts.length > 0)
  }
  return kept
}
