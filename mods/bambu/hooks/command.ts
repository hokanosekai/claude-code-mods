// /bambu: status and AMS in text, presets from the helper, or the panel.
import type { EngineInterface } from 'claude-code'

import type { HelperStatus, PrinterState } from '../types'
import { amsReport, statusReport } from './render'
import { matchFilaments } from './match'
import { resolvePath } from './paths'
import { errorReport, presetDetailReport, presetListReport } from './report'
import { inspectReport } from './report3mf'
import { isKind, toPresetDetail, toPresetList } from './replies'
import { toInspect } from './replies3mf'
import { rpcCall } from './rpc'
import { clean, untrusted } from './sanitize'
import { printer } from './state'

export const USAGE = 'usage : /bambu [status|ams|panel|presets|inspect|restart]'
export const USAGE_INSPECT = 'usage : /bambu inspect <chemin du .3mf>'
export const USAGE_PRESETS = 'usage : /bambu presets [machine|filament|process] [texte]'

// The helper's detail comes from its stderr or its hello: cleaned for the user, framed as data for the model.
const detailOf = (h: HelperStatus, forModel: boolean, fallback: string): string =>
  h.detail === null || clean(h.detail) === '' ? fallback : forModel ? untrusted('helper', h.detail) : clean(h.detail)

export function notReady(h: HelperStatus, forModel = false): string {
  switch (h.phase) {
    case 'unconfigured':
      return 'Imprimante non configurée : /plugin configure bambu (IP, numéro de série, code d’accès LAN).'
    case 'no_printer':
      return 'Imprimante non configurée : /plugin configure bambu (IP, numéro de série, code d’accès LAN). Presets, 3MF et découpe restent disponibles.'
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

// /bambu presets: ask the helper, answer in text for the user (strings cleaned, not framed).
export async function helperCommand($: EngineInterface, sub: 'presets' | 'inspect', rest: string): Promise<string> {
  if (sub === 'inspect') return inspectCommand($, rest)
  const [first = '', ...more] = rest.split(/\s+/).filter(Boolean)
  const kind = isKind(first) ? first : undefined
  const text = (kind ? more : [first, ...more]).join(' ')
  const o = await rpcCall($, 'presets.list', { kind, text })
  if (!o.ok) return errorReport(o.error, false)
  const r = toPresetList(o.result)
  if (!r) return 'bambu: réponse du helper illisible'
  // /bambu presets <kind> <exact name>: the detail of that preset, effective values and where each comes from.
  const exact = kind && text ? r.items.find(i => i.name.toLowerCase() === text.toLowerCase()) : undefined
  if (kind && exact) {
    const d = await rpcCall($, 'presets.detail', { kind, name: exact.name })
    if (!d.ok) return errorReport(d.error, false)
    const detail = toPresetDetail(d.result)
    return detail ? presetDetailReport(detail, false) : 'bambu: réponse du helper illisible'
  }
  return presetListReport(r, false)
}

// /bambu inspect <path>: the 3MF report for the user, with the slot proposal from the AMS loaded right now.
async function inspectCommand($: EngineInterface, rest: string): Promise<string> {
  const p = await resolvePath($, rest)
  if (!p) return USAGE_INSPECT
  const o = await rpcCall($, 'inspect', { path: p })
  if (!o.ok) return errorReport(o.error, false)
  const r = toInspect(o.result)
  if (!r) return 'bambu: réponse du helper illisible'
  const pr = await printer($)
  return inspectReport(r, pr && r.filaments.length > 0 ? matchFilaments(r.filaments, pr) : null, false)
}
