// Answers of the helper's preset methods, rebuilt strictly: a wrong type becomes null or is dropped, lists and strings are bounded.
// Everything stays untrusted here (names come from files on disk); report.ts frames it for Claude.
import { clean } from './sanitize'
import { index, isObj, list, oneOf, str } from './shape'

const KINDS = ['machine', 'filament', 'process'] as const
export type Kind = (typeof KINDS)[number]
export const isKind = (v: unknown): v is Kind => (KINDS as readonly unknown[]).includes(v)

// A string from the helper, cut by code point then cleaned.
export const text = (v: unknown, max: number): string => clean(str(v, max * 2), max)

export type PresetItem = { kind: Kind; name: string; origin: 'system' | 'user'; inherits: string; compatible: boolean }
export type PresetList = { items: PresetItem[]; total: number; truncated: boolean }

export function toPresetList(raw: unknown): PresetList | null {
  if (!isObj(raw) || !Array.isArray(raw.items)) return null
  const items = list(raw.items, 200, (x): PresetItem | null => {
    if (!isObj(x)) return null
    const kind = oneOf(KINDS, x.kind)
    const origin = oneOf(['system', 'user'] as const, x.origin)
    const name = text(x.name, 120)
    return kind && origin && name ? { kind, name, origin, inherits: text(x.inherits, 120), compatible: x.compatible !== false } : null
  })
  return { items, total: index(raw.total) ?? items.length, truncated: raw.truncated === true }
}

export type PresetDetail = {
  kind: Kind
  name: string
  origin: 'system' | 'user'
  chain: string[]
  entries: { key: string; value: string; from: string }[]
  truncated: boolean
  allowed: string[]
}

export function toPresetDetail(raw: unknown): PresetDetail | null {
  if (!isObj(raw)) return null
  const kind = oneOf(KINDS, raw.kind)
  const origin = oneOf(['system', 'user'] as const, raw.origin)
  const name = text(raw.name, 120)
  if (!kind || !origin || !name) return null
  return {
    kind, name, origin,
    chain: list(raw.chain, 12, x => (typeof x === 'string' ? text(x, 120) : null)),
    entries: list(raw.entries, 500, x => (isObj(x) && str(x.key) ? { key: text(x.key, 80), value: text(x.value, 200), from: text(x.from, 120) } : null)),
    truncated: raw.truncated === true,
    allowed: list(raw.allowedOverrides, 100, x => (typeof x === 'string' ? text(x, 80) : null)),
  }
}
