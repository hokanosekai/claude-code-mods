// Texts for the preset, inspection and slicing commands and tools. forModel frames every untrusted string
// (names from files, helper messages); for the user the same strings are only cleaned.
import type { PresetDetail, PresetList } from './replies'
import type { RpcError } from './rpc'
import { clean, untrusted } from './sanitize'

// 120 characters per field, for the model and for the user alike.
export const t = (field: string, s: string, forModel: boolean): string => (forModel ? untrusted(field, s) : clean(s))

export function duration(sec: number | null): string {
  if (sec === null || sec < 0) return '--'
  const m = Math.round(sec / 60)
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}`
}

export const grams = (v: number | null): string => (v === null ? '--' : `${v.toFixed(1)} g`)

const ERRORS: Record<string, string> = {
  helper_gone: 'le helper ne tourne pas (/bambu restart)',
  timeout: 'le helper ne répond pas',
  bad_params: 'paramètres refusés (par exemple un slot ou un filament absent de l’AMS actuel)',
  unknown_preset: 'preset inconnu ou illisible',
  override_refused: 'réglage refusé',
  source_refused: 'fichier refusé',
  busy: 'une découpe est déjà en cours',
  no_slicer: 'Bambu Studio introuvable : renseigne slicer_path',
  no_studio_dir: 'dossier Bambu Studio illisible : renseigne bambu_studio_dir',
  no_data_dir: 'dossier de données du mod inconnu',
  slicer_timeout: 'le slicer a dépassé son délai et a été arrêté',
  slicer_failed: 'le slicer a échoué',
  slicer_refused: 'le slicer a refusé la découpe',
  no_export: 'le slicer n’a pas produit de 3MF découpé',
  cancelled: 'découpe annulée (arrêt du helper)',
  unknown_job: 'découpe inconnue du helper (perdue à son redémarrage)',
  reply_too_large: 'réponse du helper trop volumineuse',
  internal: 'erreur interne du helper',
  no_pending: 'aucune action n’attend de confirmation (périmée ou déjà traitée)',
  expired: 'la confirmation a pris trop de temps : redemande',
  action_busy: 'une autre action attend déjà sa confirmation',
  print_busy: 'une impression est déjà en cours d’envoi',
  out_of_bounds: 'valeur hors des bornes autorisées',
  file_changed: 'le fichier a changé depuis la confirmation : rien n’a été envoyé',
  plate_unsliced: 'cette plaque n’existe pas ou n’est pas slicée',
  unknown_slice: 'découpe inconnue du helper (perdue à son redémarrage) : redécoupe',
  start_gcode_generic: 'le G-code de démarrage n’est pas celui de l’imprimante : redécoupe',
  external_refused: 'fichier non slicé ici : seul l’utilisateur peut l’imprimer avec /bambu print',
  offline: 'l’imprimante n’est pas connectée',
  send_unknown: 'commande peut-être envoyée, vérifie l’imprimante',
  send_failed: 'la commande n’a pas pu être envoyée',
  printer_refused: 'l’imprimante a refusé la commande',
  refused_by_firmware: 'commandes refusées : active le mode développeur (LAN) sur l’imprimante',
  upload_failed: 'le téléversement vers l’imprimante a échoué, rien n’a été lancé',
  printer_busy: 'imprimante occupée',
  printer_error: 'imprimante en erreur (HMS), règle-la avant d’imprimer',
  state_unknown: 'état inconnu : project_file a peut-être été envoyé, vérifie l’imprimante',
  bad_request: 'requête refusée par le helper',
  unknown_method: 'helper trop ancien pour cette action, mets le mod à jour',
}

export function errorReport(e: RpcError, forModel: boolean): string {
  const known = ERRORS[e.code]
  const detail = e.message ? ` : ${t('helper', e.message, forModel)}` : ''
  return `bambu: ${known ?? `erreur ${clean(e.code, 40)}`}${detail}`
}

// The two ways a tool answers without data: its own refusal, or the helper's error.
export const refuse = (what: string): { result: string } => ({ result: `bambu: ${what}` })
export const fail = (e: RpcError): { result: string } => ({ result: errorReport(e, true) })

export function presetListReport(l: PresetList, forModel: boolean): string {
  if (l.items.length === 0) return 'Aucun preset ne correspond.'
  const lines = l.items.map(i => `- [${i.kind}${i.origin === 'user' ? ', perso' : ''}${i.compatible ? '' : ', autre machine'}] ${t('name', i.name, forModel)}`)
  const more = l.truncated ? [`… ${l.total - l.items.length} de plus : précise le filtre.`] : []
  return [`${l.total} preset(s) :`, ...lines, ...more].join('\n')
}

export function presetDetailReport(d: PresetDetail, forModel: boolean): string {
  const head = `${d.kind} ${t('name', d.name, forModel)} (${d.origin === 'user' ? 'perso' : 'système'}), héritage : ${d.chain.map(c => t('name', c, forModel)).join(' > ')}`
  const rows = d.entries.map(e => `${t('key', e.key, forModel)} = ${t('value', e.value, forModel)}  [${t('from', e.from, forModel)}]`)
  const tail = [d.truncated ? '… liste tronquée' : '', `réglages que la découpe accepte : ${d.allowed.join(', ')}`].filter(Boolean)
  return [head, ...rows, ...tail].join('\n')
}

// The French text of a code, or null when there is none.
export const labelOf = (code: string): string | null => ERRORS[code] ?? null
export const ERROR_CODES: readonly string[] = Object.keys(ERRORS)
