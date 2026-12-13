// /bambu: status and AMS in text, or the panel.
import type { HelperStatus, PrinterState } from '../types'
import { amsReport, statusReport } from './render'

export const USAGE = 'usage : /bambu [status|ams|panel]'

export function notReady(h: HelperStatus): string {
  switch (h.phase) {
    case 'unconfigured':
      return 'Imprimante non configurée : /plugin configure bambu (IP, numéro de série, code d’accès LAN).'
    case 'installing':
      return 'Installation du helper en cours…'
    case 'starting':
      return 'Connexion à l’imprimante en cours…'
    case 'failed':
      return `Helper en échec : ${h.detail ?? 'raison inconnue'}`
    case 'incompatible':
      return `Helper incompatible (${h.detail ?? '?'}) : mets à jour le mod.`
    case 'running':
      return 'Helper démarré, en attente du premier état de l’imprimante.'
  }
}

// The text of a subcommand, for the user: strings are cleaned, not framed.
export function answer(sub: string, p: PrinterState | null, h: HelperStatus, now: number): string {
  if (sub !== 'status' && sub !== 'ams') return USAGE
  if (!p) return notReady(h)
  return sub === 'status' ? statusReport(p, now, false) : amsReport(p, false)
}
