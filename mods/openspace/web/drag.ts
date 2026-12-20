// Where the floating detail panel is: keeping its title bar on screen and its position in storage. Pure.
export type Pos = { x: number; y: number }
export type Size = { w: number; head: number } // panel width, title bar height
export type View = { w: number; h: number }

export const PANEL_KEY = 'openspace.panel'
export const KEEP = 64 // px of the title bar that stay on screen sideways, so the close button stays within reach

// The title bar always stays on screen: fully at the top and bottom, KEEP pixels at the sides.
export function clampPanel(pos: Pos, size: Size, view: View): Pos {
  const x = Math.min(view.w - KEEP, Math.max(KEEP - size.w, pos.x))
  const y = Math.min(view.h - size.head, Math.max(0, pos.y))
  return { x: Math.round(x), y: Math.round(y) }
}

export function parsePos(raw: string | null): Pos | null {
  if (raw === null) return null
  try {
    const o = JSON.parse(raw) as { x?: unknown; y?: unknown } | null
    return o && typeof o.x === 'number' && Number.isFinite(o.x) && typeof o.y === 'number' && Number.isFinite(o.y) ? { x: o.x, y: o.y } : null
  } catch {
    return null
  }
}

export const posText = (p: Pos): string => JSON.stringify({ x: p.x, y: p.y })

// The stored position when it reads, else the default, clamped to what the screen is now.
export const startPos = (raw: string | null, dflt: Pos, size: Size, view: View): Pos => clampPanel(parsePos(raw) ?? dflt, size, view)

// What to store when a drag ends: nothing if the panel did not move (a plain click must not pin the default).
export const endSave = (start: Pos, end: Pos): string | null => (start.x === end.x && start.y === end.y ? null : posText(end))

// Double-click on the title bar: forget the stored position (via del) and give back the default, clamped.
export function resetPos(del: () => void, dflt: Pos, size: Size, view: View): Pos {
  del()
  return startPos(null, dflt, size, view)
}

// True when the element is in the title bar but not on the close button (pressing the close button never starts a drag).
export const onHeadEl = (t: { closest: (sel: string) => unknown } | null): boolean => t !== null && t.closest('.panel-head') !== null && t.closest('.close') === null
