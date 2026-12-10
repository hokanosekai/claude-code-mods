// Kept from usage-meter (hamzafer/claude-code-mods, MIT): bars, colours, countdown, window filtering.
import type { UsageWindow } from '../types'

export const CELLS = 4
const BLOCKS = '▁▂▃▄▅▆▇█'
const KINDS = ['five_hour', 'seven_day']

export function bar(percent: number, cells = CELLS): string {
  const filled = (Math.min(Math.max(percent, 0), 100) / 100) * cells
  let out = ''
  for (let i = 0; i < cells; i++) {
    const cell = Math.min(Math.max(filled - i, 0), 1)
    out += BLOCKS[Math.round(cell * (BLOCKS.length - 1))]
  }
  return out
}

// Plan windows.
export function colorFor(percent: number): string {
  if (percent >= 90) return 'red'
  if (percent >= 75) return 'yellow'
  return 'green'
}

// Context window: green under 50, yellow under 80, red beyond.
export function contextColor(percent: number): string {
  if (percent >= 80) return 'red'
  if (percent >= 50) return 'yellow'
  return 'green'
}

export function countdown(ms: number): string {
  const minutes = Math.max(0, Math.ceil(ms / 60_000))
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h${String(minutes % 60).padStart(2, '0')}`
  return `${Math.floor(hours / 24)}d${String(hours % 24).padStart(2, '0')}`
}

export function resetTime(w: UsageWindow): number {
  const ms = w.resetsAt ? Date.parse(w.resetsAt) : NaN
  return Number.isFinite(ms) ? ms : 0
}

export function isStale(w: UsageWindow, now: number): boolean {
  const resetMs = resetTime(w)
  return resetMs > 0 && resetMs <= now
}

// The 5h then the 7d window; one past its reset waits for a fresh reading.
export function visibleWindows(windows: readonly UsageWindow[], now: number): UsageWindow[] {
  return windows
    .filter(w => KINDS.includes(w.kind) && Number.isFinite(w.percentUsed) && !isStale(w, now))
    .sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind))
}
