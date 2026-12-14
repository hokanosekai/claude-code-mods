// Every write to the printer goes through runAction: preflight, the helper's prepare, the person's answer, a second
// preflight, the helper's commit. A refusal at any step leaves the printer untouched (the helper is told to forget
// what it prepared, and nothing is published without its commit).
import type { EngineInterface } from 'claude-code'

import type { PrinterState } from '../types'
import { confirm, question } from './confirm'
import { matchChosen, matchFilaments } from './match'
import type { Match } from './match'
import { preflight } from './preflight'
import { LABEL, recapPause, recapPrint, recapSlot, recapStop, recapTemp, sliceOf } from './recap'
import { toCommitted, toPrepared, toPreview } from './repliesActions'
import type { Preview, Summary } from './repliesActions'
import { errorReport, refuse } from './report'
import { rpcCall } from './rpc'
import { printer, slices } from './state'
import { beginWatch, clearOwnPause, noteOwnPause } from './watch'

export type ActionSpec =
  | { kind: 'pause' | 'resume' | 'stop' }
  | { kind: 'temp'; target: 'nozzle' | 'bed'; celsius: number }
  | { kind: 'ams_slot'; slot: number; filamentPreset: string; color?: string }
  | { kind: 'print'; sliceId: string; plate: number; slots?: number[] } // slots: one global tray id per filament, chosen by the caller

// Where the request came from: a tool call of Claude, a command the person typed, a button of the panel.
export type Source = 'tool' | 'command' | 'button'

// Every write asks, whatever its source (user decision 2026-12-14, deviation from spec 7 for pause and resume).

// The tray_info_idx of the filament the printer is using, to find its temperature range. null when unknown.
export function activeFilamentId(p: PrinterState): string | null {
  const a = p.activeSlot
  if (a.kind === 'external') return p.external?.presetId ?? null
  if (a.kind === 'ams') return p.ams.flatMap(x => x.slots).find(s => s.global === a.global)?.presetId ?? null
  return null
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')

type PrintPlan = { preview: Preview; match: Match; useAms: boolean; warns: string[] }

// What a print needs besides the slice: the 3MF's own view of itself and where each of its filaments will come from.
async function planPrint($: EngineInterface, sliceId: string, plate: number, p: PrinterState, slots?: number[]): Promise<PrintPlan | string> {
  const o = await rpcCall($, 'print.preview', { sliceId })
  if (!o.ok) return errorReport(o.error, true)
  const preview = toPreview(o.result)
  if (!preview) return 'bambu: réponse du helper illisible'
  if (!preview.inspect.plates.some(x => x.index === plate && x.sliced)) return `bambu: la plaque ${plate} n’existe pas ou n’est pas slicée`
  const fil = preview.inspect.filaments
  if (slots && slots.length !== fil.length) return `bambu: amsSlots a ${slots.length} entrées, la plaque a ${fil.length} filament(s) : une entrée par filament, dans l’ordre du 3MF`
  const match = slots ? matchChosen(fil, p, slots) : matchFilaments(fil, p)
  const missing = match.picks.filter(x => x.slot === null)
  if (missing.length > 0) return `bambu: refus, ${missing.map(x => `le filament ${x.id} n’a aucun slot ${slots ? 'chargé (slot choisi vide ou absent)' : 'compatible chargé'}`).join(' ; ')}`
  const warns: string[] = []
  const model = preview.inspect.model
  if (model && !norm(model).includes(norm(p.model))) warns.push(`3MF prévu pour ${model}, imprimante ${p.model}`)
  return { preview, match, useAms: match.amsMapping.some(g => g >= 0 && g < 128), warns }
}

function paramsOf(spec: ActionSpec, p: PrinterState, plan: PrintPlan | null, source: Source): unknown {
  switch (spec.kind) {
    case 'temp': return { target: spec.target, celsius: spec.celsius, filamentId: spec.target === 'nozzle' ? activeFilamentId(p) ?? '' : '' }
    case 'ams_slot': return { slot: spec.slot, filamentPreset: spec.filamentPreset, color: spec.color ?? '' }
    case 'print': return {
      sliceId: spec.sliceId, plate: spec.plate, amsMapping: plan?.match.amsMapping ?? [], useAms: plan?.useAms ?? false,
      name: plan?.preview.inspect.title ?? '', allowExternal: source === 'command',
    }
    default: return {}
  }
}

function recapOf(s: Summary, p: PrinterState, plan: PrintPlan | null, jobs: Awaited<ReturnType<typeof slices>>): string[] {
  switch (s.kind) {
    case 'stop': return recapStop(p)
    case 'pause': return recapPause(p, false)
    case 'resume': return recapPause(p, true)
    case 'temp': return recapTemp(s, p)
    case 'ams_slot': return recapSlot(s, p)
    case 'print':
      if (!plan) throw new Error('print without a plan') // unreachable: runAction plans every print before preparing it
      return recapPrint(s, p, plan.preview.inspect, plan.match, sliceOf(jobs, s.sliceId), plan.warns)
  }
}

// A function declaration: the engine follows $ only into those.
async function cancel($: EngineInterface, token: string): Promise<void> {
  await rpcCall($, 'action.cancel', { token }).catch(() => undefined)
}

// What the helper prepared must be what was asked: same kind and same key values.
function sameAsSpec(spec: ActionSpec, s: Summary): boolean {
  if (spec.kind !== s.kind) return false
  switch (s.kind) {
    case 'temp': return spec.kind === 'temp' && s.target === spec.target && s.celsius === spec.celsius
    case 'ams_slot': return spec.kind === 'ams_slot' && s.slot === spec.slot
    case 'print': return spec.kind === 'print' && s.sliceId === spec.sliceId && s.plate === spec.plate
    default: return true
  }
}

// What is loaded in a slot, as the printer reports it: a change of it between the recap and the answer is refused.
function slotContent(p: PrinterState, g: number): string {
  const s = g === 254 ? p.external : p.ams.flatMap(a => a.slots).find(x => x.global === g)
  return s ? JSON.stringify([s.empty, s.type, s.brand, s.color, s.presetId]) : ''
}

// What the person reads after a success: honest about a command the printer did not confirm.
function done(spec: ActionSpec, acked: boolean): string {
  const what = { pause: 'pause envoyée', resume: 'reprise envoyée', stop: 'arrêt envoyé', temp: 'température envoyée', ams_slot: 'réglage du slot envoyé', print: 'impression envoyée' }[spec.kind]
  return `bambu: ${what}${acked ? ', confirmée par l’imprimante' : ', envoyée mais l’imprimante ne l’a pas confirmée (regarde son écran)'}`
}

async function runActionLocked($: EngineInterface, spec: ActionSpec, source: Source): Promise<{ result: string }> {
  const slot = spec.kind === 'ams_slot' ? spec.slot : undefined
  const now = await $.clock.now()
  const p = await printer($)
  const first = preflight(spec.kind, p, now, slot)
  if (first.length > 0 || !p) return refuse(`refus, ${first.join(' ; ')}`)

  let plan: PrintPlan | null = null
  if (spec.kind === 'print') {
    const r = await planPrint($, spec.sliceId, spec.plate, p, spec.slots)
    if (typeof r === 'string') return { result: r }
    plan = r
  }
  const prep = await rpcCall($, 'action.prepare', { kind: spec.kind, params: paramsOf(spec, p, plan, source) })
  if (!prep.ok) return { result: errorReport(prep.error, source === 'tool') }
  const prepared = toPrepared(prep.result)
  if (!prepared) return refuse('réponse du helper illisible')
  const { token } = prepared

  // The helper holds one prepared action at a time: every path that does not reach commit tells it to forget the token.
  let committed = false
  try {
    if (!sameAsSpec(spec, prepared.summary)) return refuse('le helper a préparé autre chose que la demande, rien n’a été envoyé')
    const verdict = await confirm($, question(recapOf(prepared.summary, p, plan, await slices($))), LABEL[spec.kind], spec.kind === 'print' ? 'Imprimer' : 'Bambu')
    if (!verdict.ok) return refuse(verdict.reason)
    // The answer can take minutes: what was true at the recap must still be true now.
    const now2 = await $.clock.now()
    const p2 = await printer($)
    const again = preflight(spec.kind, p2, now2, slot)
    let changed = again.join(' ; ')
    if (!changed && spec.kind === 'print' && p2) {
      const re = await planPrint($, spec.sliceId, spec.plate, p2, spec.slots)
      if (typeof re === 'string') changed = re.replace(/^bambu: /, '')
      else if (prepared.summary.kind === 'print' && re.preview.sha256 !== prepared.summary.sha256) changed = 'le fichier a changé'
      else if (JSON.stringify(re.match.amsMapping) !== JSON.stringify(plan?.match.amsMapping)) changed = 'l’AMS a changé depuis le récapitulatif'
    }
    if (!changed && spec.kind === 'print' && p2 && spec.slots && spec.slots.some(g => slotContent(p2, g) !== slotContent(p, g))) changed = 'le contenu d’un slot choisi a changé'
    if (!changed && spec.kind === 'temp' && spec.target === 'nozzle' && p2 && activeFilamentId(p2) !== activeFilamentId(p)) changed = 'le filament actif a changé'
    if (!changed && spec.kind === 'ams_slot' && p2 && slotContent(p2, spec.slot) !== slotContent(p, spec.slot)) changed = 'le contenu du slot a changé'
    if (changed) return refuse(`l’état a changé depuis le récapitulatif (${changed}), rien n’a été envoyé`)
    // Our own pause is not news: noted before the command goes out (the report can arrive first), undone if it failed.
    // Inside the guarded block: if noting it throws, the token is cancelled, not left held.
    if (spec.kind === 'pause') await noteOwnPause($)
    committed = true
  } finally {
    if (!committed) await cancel($, token)
  }

  const res = await rpcCall($, 'action.commit', { token }, 20_000)
  if (!res.ok) {
    if (spec.kind === 'pause') await clearOwnPause($)
    return { result: errorReport(res.error, source === 'tool') }
  }
  const c = toCommitted(res.result)
  if (!c) return refuse('réponse du helper illisible')
  if (spec.kind === 'print') {
    await beginWatch($, spec.sliceId)
    return { result: `bambu: envoi lancé (téléversement puis démarrage). Le panneau montre l’avancement ; le mod te réveille par des messages « [bambu] événement=... » à la première couche, à la fin ou en cas de problème : réponds alors avec bambu_status, sans agir sur l’imprimante sans confirmation.` }
  }
  return { result: done(spec, c.acked) }
}

// One action at a time, from the first line to the end of the commit: taken before any await, released on every way out.
let running = false

export async function runAction($: EngineInterface, spec: ActionSpec, source: Source): Promise<{ result: string }> {
  if (running) return refuse('une action est déjà en cours, rien n’a été envoyé')
  running = true
  try {
    return await runActionLocked($, spec, source)
  } finally {
    running = false
  }
}
