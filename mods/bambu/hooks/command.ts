// /bambu: status and AMS in text, or the panel.
import type { HelperStatus, PrinterState } from '../types'
import { amsReport, statusReport } from './render'
import { clean, untrusted } from './sanitize'

export const USAGE = 'usage : /bambu [status|ams|panel|restart]'

// The helper's detail comes from its stderr or its hello: cleaned for the user, framed as data for the model.
const detailOf = (h: HelperStatus, forModel: boolean, fallback: string): string =>
  h.detail === null || clean(h.detail) === '' ? fallback : forModel ? untrusted('helper', h.detail) : clean(h.detail)

export function notReady(h: HelperStatus, forModel = false): string {
  switch (h.phase) {
    case 'unconfigured':
      return 'Imprimante non configurée : /plugin configure bambu (IP, numéro de série, code d’accès LAN).'
    case 'installing':
      return 'Installation du helper en cours…'
    case 'starting':
      return h.detail === null ? 'Connexion à l’imprimante en cours…' : `Connexion à l’imprimante en cours (${detailOf(h, forModel, '')})…`
    case 'failed':
      return `Helper en échec : ${detailOf(h, forModel, 'raison inconnue')}`
    case 'incompatible':
      return `Helper incompatible (${detailOf(h, forModel, '?')}) : mets à jour le mod.`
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
