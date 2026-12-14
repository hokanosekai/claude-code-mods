// The text of the question for each action: what is really going to happen first, then the details.
// Every line goes through confirm.question, which cleans and bounds it. The first line holds the action and verified data
// only; each value from a file or from the printer sits alone on its own line inside <untrusted>.
import type { PrinterState, SliceJob } from '../types'
import { duration } from './report'
import { framed } from './sanitize'
import type { Match } from './match'
import type { Inspect3mf } from './replies3mf'
import type { Summary } from './repliesActions'

const who = (p: PrinterState): string => `${p.model} (…${p.serial4})`

export const slotName = (g: number): string => (g === 254 ? 'bobine externe' : `AMS ${Math.floor(g / 4) + 1} slot ${(g % 4) + 1}`)

export const LABEL = { print: 'Imprimer', stop: 'Arrêter', temp: 'Appliquer', ams_slot: 'Appliquer', pause: 'Mettre en pause', resume: 'Reprendre' } as const

// The slice job the registry id belongs to, for the time and grams the slicer reported.
export function sliceOf(jobs: Record<string, SliceJob>, sliceId: string) {
  return Object.values(jobs).find(j => j.result?.sliceId === sliceId)?.result ?? null
}

export function recapStop(p: PrinterState): string[] {
  const j = p.job
  return [`ARRÊTER l’impression sur ${who(p)} ? Elle ne pourra pas être reprise.`, `En cours : ${framed(j.file ?? 'fichier inconnu')} · ${j.percent ?? 0} %`]
}

export function recapPause(p: PrinterState, resume: boolean): string[] {
  return [`${resume ? 'REPRENDRE' : 'METTRE EN PAUSE'} l’impression sur ${who(p)} ?`, `En cours : ${framed(p.job.file ?? 'fichier inconnu')} · ${p.job.percent ?? 0} %`]
}

export function recapTemp(s: Extract<Summary, { kind: 'temp' }>, p: PrinterState): string[] {
  const t = s.target === 'nozzle' ? 'la buse' : 'le plateau'
  const cur = s.target === 'nozzle' ? p.temps.nozzle : p.temps.bed
  const b = s.bound
  return [
    s.celsius === 0 ? `ÉTEINDRE ${t} sur ${who(p)} ?` : `CHAUFFER ${t} à ${s.celsius} °C sur ${who(p)} ?`,
    `Actuellement ${cur.current === null ? '--' : Math.round(cur.current)} °C, cible ${cur.target === null ? '--' : Math.round(cur.target)} °C`,
    b.source === 'preset' ? `Bornes du filament actif : 0 (éteint) ou ${b.lo} à ${b.hi} °C` : `Bornes dures, aucun filament connu : 0 (éteint) ou ${b.lo} à ${b.hi} °C`,
  ]
}

export function recapSlot(s: Extract<Summary, { kind: 'ams_slot' }>, p: PrinterState): string[] {
  return [
    `RÉGLER ${slotName(s.slot)} sur ${who(p)} ?`,
    `Filament : ${framed(s.filament)}`,
    `Réglage : ${framed(`${s.trayType} · id ${s.trayInfoIdx} · couleur #${s.color.slice(0, 6)}`)} · buse ${s.tempMin} à ${s.tempMax} °C`,
    'Ne déplace aucun filament : change seulement ce que l’imprimante croit avoir chargé.',
  ]
}

export function recapPrint(s: Extract<Summary, { kind: 'print' }>, p: PrinterState, inspect: Inspect3mf, m: Match, result: { plates: { index: number; timeSec: number | null; grams: number[] }[] } | null, warns: string[]): string[] {
  const lines = [`IMPRIMER plaque ${s.plate} · sha256 ${s.sha256.slice(0, 12)} sur ${who(p)} ?`, `Fichier : ${framed(inspect.title || s.subtask)}`]
  lines.push(s.external ? 'Source : fichier non slicé ici, G-code non vérifié' : 'Source : tranché ici par Bambu Studio')
  const plate = result?.plates.find(x => x.index === s.plate)
  if (plate) lines.push(`Durée estimée ${duration(plate.timeSec)} · ${plate.grams.map(g => `${g.toFixed(1)} g`).join(' + ') || '--'}`)
  for (const pk of m.picks) {
    const f = inspect.filaments.find(x => x.id === pk.id)
    lines.push(`Filament ${pk.id} -> ${pk.slot === null ? 'AUCUN SLOT' : slotName(pk.slot)} : ${framed(`${f?.type ?? ''} ${f?.color ?? ''} (${pk.note})`)}`)
  }
  for (const w of [...m.warnings, ...warns].slice(0, 5)) lines.push(`Attention : ${framed(w)}`)
  lines.push(`Le fichier est envoyé à l’imprimante, puis l’impression démarre (${s.useAms ? 'AMS' : 'bobine externe'}).`)
  return lines
}
