// What must hold before an action is proposed, and again right before it is sent (the confirmation can wait a long
// time). Pure: the refusals are plain French sentences, empty when all is well.
import type { PrinterState } from '../types'
import { shownConnection } from './model'

export type ActionKind = 'pause' | 'resume' | 'stop' | 'temp' | 'ams_slot' | 'print'

const IDLE_LIKE = ['IDLE', 'FINISH', 'FAILED']
const ACTIVE = ['RUNNING', 'PAUSE', 'PREPARE']

export function preflight(kind: ActionKind, p: PrinterState | null, now: number, slot?: number): string[] {
  if (!p) return ['imprimante inconnue : rien n’est connecté']
  const out: string[] = []
  if (shownConnection(p, now) !== 'online') out.push('l’imprimante n’est pas en ligne')
  if (p.commands === 'refused_by_firmware') out.push('commandes refusées par le firmware, active le mode développeur')
  const s = p.job.state
  switch (kind) {
    case 'print':
      if (!IDLE_LIKE.includes(s)) out.push(`l’imprimante n’est pas libre (${s})`)
      break
    case 'pause':
      if (s !== 'RUNNING') out.push('aucune impression en cours à mettre en pause')
      break
    case 'resume':
      if (s !== 'PAUSE') out.push('aucune impression en pause à reprendre')
      break
    case 'stop':
      if (!ACTIVE.includes(s)) out.push('aucune impression à arrêter')
      break
    case 'ams_slot': {
      const inUse = slot !== undefined && (p.activeSlot.kind === 'ams' ? p.activeSlot.global === slot : p.activeSlot.kind === 'external' && slot === 254)
      if (ACTIVE.includes(s) && inUse) out.push('ce slot est celui de l’impression en cours')
      break
    }
    case 'temp':
      break
  }
  return out
}
