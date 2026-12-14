// Matching the filaments of a 3MF to the loaded AMS slots. Pure: no I/O, no clock.
import type { PrinterState, Slot } from '../types'
import { hexColor } from './render'

export type Need = { id: number; type: string; color: string } // 1-based id of the 3MF, color "#RRGGBB" or ""
export type Pick = {
  id: number // the 3MF filament
  slot: number | null // global slot (ams*4+local, 254 external), null when nothing fits
  quality: 'exact' | 'close' | 'type_only' | 'mismatch' | 'none'
  note: string
}
export type Match = { picks: Pick[]; warnings: string[]; amsMapping: number[] }

export const CLOSE_DISTANCE = 60 // RGB euclidean distance under which two colors read as the same

export function colorDistance(a: string, b: string): number | null {
  const pa = /^#([0-9A-F]{6})$/.exec(a.toUpperCase())
  const pb = /^#([0-9A-F]{6})$/.exec(b.toUpperCase())
  if (!pa || !pb) return null
  const c = (h: string) => [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16))
  const [x, y] = [c(pa[1]!), c(pb[1]!)]
  return Math.hypot(x[0]! - y[0]!, x[1]! - y[1]!, x[2]! - y[2]!)
}

const slotsOf = (p: PrinterState): Slot[] => [...p.ams.flatMap(a => a.slots), ...(p.external ? [p.external] : [])].filter(s => !s.empty)

const sameType = (a: string, b: string | null) => b !== null && a.trim().toUpperCase() === b.trim().toUpperCase()

// For each needed filament, the best loaded slot. Unused slots come first; sharing a slot is allowed but warned.
export const UNKNOWN_AMS = 'AMS inconnue, correspondance non vérifiée'

export function matchFilaments(needs: readonly Need[], p: PrinterState | null): Match {
  if (!p) {
    return {
      picks: needs.map(n => ({ id: n.id, slot: null, quality: 'none' as const, note: 'AMS inconnue' })),
      warnings: [UNKNOWN_AMS],
      amsMapping: [],
    }
  }
  const warnings: string[] = p.connection === 'online' ? [] : [UNKNOWN_AMS]
  const slots = slotsOf(p)
  const used = new Map<number, number>() // slot -> how many filaments took it
  const picks: Pick[] = []
  for (const n of needs) {
    const typed = slots.filter(s => sameType(n.type, s.type))
    let best: { s: Slot; dist: number | null } | null = null
    for (const s of typed) {
      const sc = hexColor(s.color)
      const dist = n.color && sc ? colorDistance(n.color, sc) : null
      // order: a close or exact color first (even on a slot already taken), then a slot nobody took yet,
      // then the closest color (an unknown color ranks last)
      const rank = (x: { s: Slot; dist: number | null }) =>
        (x.dist === null || x.dist > CLOSE_DISTANCE ? 1e13 : 0) + (used.has(x.s.global) ? 1e12 : 0) + (x.dist ?? 1e9)
      const cand = { s, dist }
      if (!best || rank(cand) < rank(best)) best = cand
    }
    if (!best) {
      picks.push({ id: n.id, slot: null, quality: 'none', note: `aucun slot ${n.type || 'de ce type'} chargé` })
      warnings.push(`filament ${n.id} (${n.type || '?'}) : aucun slot compatible chargé`)
      continue
    }
    const quality: Pick['quality'] =
      best.dist === null ? 'type_only' : best.dist === 0 ? 'exact' : best.dist <= CLOSE_DISTANCE ? 'close' : 'type_only'
    if (used.has(best.s.global)) warnings.push(`filament ${n.id} partage le slot ${best.s.global} avec un autre filament`)
    if (quality === 'type_only') warnings.push(`filament ${n.id} : même type, couleur différente ou inconnue`)
    used.set(best.s.global, (used.get(best.s.global) ?? 0) + 1)
    picks.push({ id: n.id, slot: best.s.global, quality, note: quality })
  }
  const max = Math.max(0, ...needs.map(n => n.id))
  const amsMapping = Array.from({ length: max }, () => -1)
  for (const pk of picks) if (pk.slot !== null) amsMapping[pk.id - 1] = pk.slot
  return { picks, warnings, amsMapping }
}

// The slots the caller chose, one per filament (3MF order): used as given, never replaced. A slot that is not loaded
// refuses (slot null); a type or colour that disagrees with the filament is only a warning the person reads in the dialog.
export function matchChosen(needs: readonly Need[], p: PrinterState | null, chosen: readonly number[]): Match {
  if (!p) {
    return { picks: needs.map(n => ({ id: n.id, slot: null, quality: 'none' as const, note: 'AMS inconnue' })), warnings: [UNKNOWN_AMS], amsMapping: [] }
  }
  const picks: Pick[] = []
  const warnings: string[] = p.connection === 'online' ? [] : [UNKNOWN_AMS]
  const all = [...p.ams.flatMap(a => a.slots), ...(p.external ? [p.external] : [])]
  const used = new Set<number>()
  needs.forEach((n, i) => {
    const g = chosen[i]
    const s = g === undefined ? undefined : all.find(x => x.global === g)
    if (g === undefined || !s || s.empty) {
      picks.push({ id: n.id, slot: null, quality: 'none', note: 'slot choisi vide ou absent' })
      warnings.push(`filament ${n.id} : le slot choisi ${g ?? '?'} est vide ou absent`)
      return
    }
    const sc = hexColor(s.color)
    const dist = n.color && sc ? colorDistance(n.color, sc) : null
    const far = dist === null || dist > CLOSE_DISTANCE
    let quality: Pick['quality']
    let note: string
    if (!sameType(n.type, s.type)) {
      quality = 'mismatch'
      note = `choisi, type différent : ${s.type ?? '?'} chargé`
      warnings.push(`filament ${n.id} : ${n.type || '?'} demandé, ${s.type ?? '?'} chargé dans le slot choisi`)
    } else {
      quality = dist === 0 ? 'exact' : far ? 'type_only' : 'close'
      note = `choisi, ${quality}`
    }
    if (far) warnings.push(`filament ${n.id} : couleur du slot choisi différente ou inconnue`)
    if (used.has(g)) warnings.push(`filament ${n.id} partage le slot ${g} avec un autre filament`)
    used.add(g)
    picks.push({ id: n.id, slot: g, quality, note })
  })
  const max = Math.max(0, ...needs.map(n => n.id))
  const amsMapping = Array.from({ length: max }, () => -1)
  for (const pk of picks) if (pk.slot !== null) amsMapping[pk.id - 1] = pk.slot
  return { picks, warnings, amsMapping }
}
