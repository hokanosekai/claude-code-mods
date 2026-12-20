// The plan quota windows, read the way better-line reads them: usage().rateLimits with kind, percentUsed and resetsAt.
import type { Limit } from '../shared/wire'

const KINDS = ['five_hour', 'seven_day']

// Only the two plan windows, a row without a finite percent is dropped, the reset time (an ISO string) becomes a ms epoch when it parses.
export function limitsOf(usage: unknown): Limit[] {
  const rows = (usage as { rateLimits?: unknown } | null | undefined)?.rateLimits
  if (!Array.isArray(rows)) return []
  const out: Limit[] = []
  for (const w of rows) {
    if (!w || typeof w !== 'object') continue
    const r = w as { kind?: unknown; percentUsed?: unknown; resetsAt?: unknown }
    if (typeof r.kind !== 'string' || !KINDS.includes(r.kind) || typeof r.percentUsed !== 'number' || !Number.isFinite(r.percentUsed)) continue
    const at = typeof r.resetsAt === 'string' ? Date.parse(r.resetsAt) : typeof r.resetsAt === 'number' ? r.resetsAt : Number.NaN
    out.push({ kind: r.kind as Limit['kind'], pct: r.percentUsed, ...(Number.isSafeInteger(at) && at >= 0 ? { resetsAt: at } : {}) })
  }
  return out
}
