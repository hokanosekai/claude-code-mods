// Who an avatar is. The look comes from the same stable hash as the pseudo (the session id, the agent id for a subagent), the top colour from the model family.
import { fnv1a } from '../shared/hash'

export const HAIR_STYLES = ['short', 'long', 'bun', 'curly', 'buzz', 'quiff'] as const
export const ACCESSORIES = ['none', 'glasses', 'headphones', 'beanie', 'beard'] as const
export const TOP_STYLES = ['tee', 'hoodie', 'shirt'] as const
export const FAMILIES = ['opus', 'sonnet', 'haiku', 'other'] as const
export type HairStyle = (typeof HAIR_STYLES)[number]
export type Accessory = (typeof ACCESSORIES)[number]
export type TopStyle = (typeof TOP_STYLES)[number]
export type Family = (typeof FAMILIES)[number]

export type Look = { hair: string; skin: string; shirt: string; pants?: string; style: HairStyle; acc: Accessory; top: TopStyle; accent: string }

export const FAMILY_COLOR: Record<Family, string> = { opus: '#8a5cc4', sonnet: '#3d7be0', haiku: '#3cb371', other: '#8d96a8' }
const HAIR = ['#2b1d14', '#e8c547', '#7a4bd1', '#c2452d', '#eeeeee', '#3b2a20', '#1f6fb2', '#e07bd1']
const SKIN = ['#f3cfa6', '#d9a06e', '#9a6440', '#f0c094']
const ACCENT = ['#e64c3c', '#f4c430', '#2ec4b6', '#e07bd1', '#ff8c2b', '#3d7be0']

export function modelFamily(model: string | undefined): Family {
  const m = (model ?? '').toLowerCase()
  if (m.includes('opus')) return 'opus'
  if (m.includes('sonnet')) return 'sonnet'
  if (m.includes('haiku')) return 'haiku'
  return 'other'
}

// The key the pseudo uses: the session id, else the pid.
export const lookKey = (s: { sid: string; pid: number }): string => s.sid || String(s.pid)

const pick = <T>(list: readonly T[], key: string, salt: string): T => list[fnv1a(`${salt}:${key}`) % list.length] as T

// One map per family, keyed by the key itself: a lookup builds no string.
const cache: Record<Family, Map<string, Look>> = { opus: new Map(), sonnet: new Map(), haiku: new Map(), other: new Map() }
let cached = 0
// Memoised: the page asks for every avatar on every frame.
export function lookOf(key: string, family: Family = 'other'): Look {
  const m = cache[family]
  let l = m.get(key)
  if (!l) {
    if (cached >= 1024) {
      for (const f of FAMILIES) cache[f].clear()
      cached = 0
    }
    l = {
      hair: pick(HAIR, key, 'hair'), skin: pick(SKIN, key, 'skin'), shirt: FAMILY_COLOR[family],
      style: pick(HAIR_STYLES, key, 'style'), acc: pick(ACCESSORIES, key, 'acc'), top: pick(TOP_STYLES, key, 'top'), accent: pick(ACCENT, key, 'accent'),
    }
    m.set(key, l)
    cached++
  }
  return l
}
