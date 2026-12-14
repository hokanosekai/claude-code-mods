// Pure text of the mod: status line, reports for /bambu and the tools, small formatters.
import type { Ams, Connection, JobState, PrinterState, Slot, Temp } from '../types'
import { meaningOf } from './hms'
import { shownConnection } from './model'
import { clean, untrusted } from './sanitize'

export function hexColor(c: string | null): string | null {
  if (!c) return null
  const m = /^([0-9a-fA-F]{6})([0-9a-fA-F]{2})?$/.exec(c)
  return m ? `#${m[1]!.toUpperCase()}` : null
}

export function duration(min: number | null): string {
  if (min === null || !Number.isFinite(min) || min < 0) return '--'
  const m = Math.round(min)
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}`
}

export function ago(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)} min`
  return `${Math.floor(s / 3600)} h`
}

const JOB: Record<JobState, string> = {
  IDLE: 'au repos', PREPARE: 'préparation', RUNNING: 'impression', PAUSE: 'en pause',
  FINISH: 'terminé', FAILED: 'échec', UNKNOWN: 'inconnu',
}
export const jobLabel = (s: JobState): string => JOB[s]

const CONN: Record<Connection, string> = {
  connecting: 'connexion…', online: 'en ligne', reconnecting: 'reconnexion', offline: 'hors ligne',
  auth_failed: 'code refusé', bad_serial: 'numéro de série incorrect', stale: 'sans nouvelles',
}
export const connLabel = (c: Connection): string => CONN[c]

const temp = (t: Temp): string =>
  t.current === null ? '--' : t.target === null || t.target === 0 ? `${Math.round(t.current)}°` : `${Math.round(t.current)}/${Math.round(t.target)}°`

export function tempsLine(p: PrinterState): string {
  const parts = [`buse ${temp(p.temps.nozzle)}`, `plateau ${temp(p.temps.bed)}`]
  if (p.temps.chamber !== null) parts.push(`ch. ${Math.round(p.temps.chamber)}°`)
  return parts.join(' · ')
}

export const remainText = (s: Slot): string => (s.empty ? '' : s.remain === null ? '?' : `${s.remain}%`)

export function humidityText(a: Ams): string {
  if (a.humidityPct !== null) return `humidité ${a.humidityPct}%`
  if (a.humidityLevel !== null) return `humidité ${a.humidityLevel}/5`
  return ''
}

const isActiveJob = (s: JobState) => s === 'RUNNING' || s === 'PAUSE' || s === 'PREPARE'

function progress(p: PrinterState): string {
  const j = p.job
  const parts = [`${j.percent ?? 0}%`, duration(j.remainingMin)]
  if (j.layer !== null && j.totalLayers) parts.push(`c${j.layer}/${j.totalLayers}`)
  return parts.join(' · ')
}

export function statusLine(p: PrinterState | null, now: number): string {
  if (!p) return '🖨 non configuré'
  const c = shownConnection(p, now)
  if (c === 'offline' || c === 'auth_failed' || c === 'bad_serial') return `🖨 ${connLabel(c)}`
  if (isActiveJob(p.job.state)) return `🖨 ${p.job.state === 'PAUSE' ? 'pause ' : ''}${progress(p)}`
  if (c === 'online') return p.job.state === 'IDLE' ? '🖨 idle' : `🖨 ${jobLabel(p.job.state)}`
  return `🖨 ${connLabel(c)}`
}

// forModel: untrusted strings are framed (tool results); otherwise only cleaned (the user's own command).
export function statusReport(p: PrinterState, now: number, forModel: boolean): string {
  const c = shownConnection(p, now)
  const seen = p.lastMessageAt === null ? 'aucun message reçu' : `dernier message il y a ${ago(now - p.lastMessageAt)}`
  const j = p.job
  const lines = [`${p.model} (…${p.serial4}) · ${connLabel(c)} · ${seen}`]
  const jobParts = [jobLabel(j.state)]
  if (isActiveJob(j.state)) {
    jobParts.push(`${j.percent ?? 0}%`, `reste ${duration(j.remainingMin)}`)
    if (j.layer !== null && j.totalLayers) jobParts.push(`couche ${j.layer}/${j.totalLayers}`)
  }
  lines.push(`Tâche : ${jobParts.join(' · ')}`)
  if (j.file) {
    const name = forModel ? untrusted('file', j.file) : clean(j.file)
    lines.push(`Fichier : ${name}${j.plate !== null ? ` · plate ${j.plate}` : ''}`)
  }
  lines.push(`Températures : ${tempsLine(p)}`)
  if (p.errors.length > 0) {
    const codes = p.errors.map(e => field('error', e.code, forModel)).filter(c => c !== '')
    if (codes.length > 0) lines.push(`Erreurs : ${codes.join(', ')}`)
    for (const e of p.errors.slice(0, 5)) lines.push(errorLine(e, forModel))
  }
  if (p.commands === 'refused_by_firmware') lines.push('Commandes refusées par le firmware (mode développeur ?)')
  return lines.join('\n')
}

// One error: its code and what it means. The helper's label first, else the text of Bambu Studio's HMS table.
function errorLine(e: { code: string; label: string | null }, forModel: boolean): string {
  const code = field('error', e.code, forModel) || '?'
  const text = e.label ?? meaningOf(e.code)
  if (text === null || clean(text) === '') return `Erreur : ${code} : code inconnu de la table Bambu Studio`
  return `Erreur : ${code} : ${forModel ? untrusted('hms', text, 300) : clean(text, 300)}`
}

// A printer-sourced string: framed for the model, only cleaned for the user. '' when nothing is left of it.
const field = (name: string, v: string | null, forModel: boolean): string =>
  clean(v) === '' ? '' : forModel ? untrusted(name, v) : clean(v)

// head is the line's lead: the active marker and slot number, or the external spool's own.
function slotLine(s: Slot, head: string, forModel: boolean): string {
  if (s.empty) return `${head}  vide`
  const brand = field('brand', s.brand, forModel)
  const type = field('type', s.type, forModel)
  const name = brand && type ? `${brand} (${type})` : brand || type || '?'
  return `${head}  ${name} · ${hexColor(s.color) ?? '?'} · ${remainText(s)}`
}

export function amsReport(p: PrinterState, forModel: boolean): string {
  const lines: string[] = []
  for (const a of p.ams) {
    const head = [`AMS ${a.id + 1}`, humidityText(a), a.temp !== null ? `${Math.round(a.temp)}°` : ''].filter(Boolean)
    lines.push(head.join(' · '))
    for (const s of a.slots) {
      const active = p.activeSlot.kind === 'ams' && p.activeSlot.global === s.global
      lines.push(slotLine(s, `${active ? '▶' : ' '} ${s.local + 1}${forModel ? ` (id ${s.global})` : ''}`, forModel))
    }
  }
  if (p.external) lines.push(slotLine(p.external, `${p.activeSlot.kind === 'external' ? '▶ ext' : 'ext'}${forModel ? ' (id external)' : ''}`, forModel))
  return lines.length > 0 ? lines.join('\n') : 'Aucun AMS ni bobine externe signalés.'
}
