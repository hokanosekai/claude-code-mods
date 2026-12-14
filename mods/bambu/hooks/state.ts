// The mod's $.state: printers by local id, the helper's status, a tick for freshness, a supervisor generation.
import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { HelperStatus, PrinterState, PrintTask, SliceJob, WatchState } from '../types'
import { PRINTER_ID } from './model'
import { statusLine } from './render'

// Change a shape tag when the stored value's fields change: an older value is then declined.
export const printersAtom = atom({ plugin: 'bambu', key: 'printers' } as const, {} as Record<string, PrinterState>, { shape: 'p1' })
export const helperAtom = atom(
  { plugin: 'bambu', key: 'helper' } as const,
  { phase: 'unconfigured', detail: null, version: null } as HelperStatus,
  { shape: 'h2' },
)
export const tickAtom = atom({ plugin: 'bambu', key: 'tick' } as const, 0, { shape: 't1' })
export const genAtom = atom({ plugin: 'bambu', key: 'gen' } as const, 0, { shape: 'g1' })

export const slicesAtom = atom({ plugin: 'bambu', key: 'slices' } as const, {} as Record<string, SliceJob>, { shape: 's1' })
const KEEP_SLICES = 4

export const printsAtom = atom({ plugin: 'bambu', key: 'prints' } as const, {} as Record<string, PrintTask>, { shape: 'pr1' })
const KEEP_PRINTS = 2

export const NO_WATCH: WatchState = { run: 0, job: null, startedAt: null, active: false, fired: {}, ownPauseAt: null, startedSentAt: null, queue: [], recent: [] }
export const watchAtom = atom({ plugin: 'bambu', key: 'watch' } as const, NO_WATCH, { shape: 'w1' })

export async function printer($: EngineInterface): Promise<PrinterState | null> {
  return (await read($, printersAtom))[PRINTER_ID] ?? null
}

export async function refreshStatus($: EngineInterface): Promise<void> {
  try {
    const [p, now] = await Promise.all([printer($), $.clock.now()])
    $.ui.status(statusLine(p, now))
  } catch {}
}

export async function putPrinter($: EngineInterface, p: PrinterState): Promise<void> {
  await update($, printersAtom, all => ({ ...all, [p.id]: p }))
  await refreshStatus($)
}

// After a reload the last state is kept but shown stale until the helper speaks again.
export async function markStale($: EngineInterface): Promise<void> {
  await update($, printersAtom, all => {
    const out: Record<string, PrinterState> = {}
    for (const [k, p] of Object.entries(all)) out[k] = p.connection === 'online' ? { ...p, connection: 'stale' } : p
    return out
  })
  await refreshStatus($)
}

export async function setHelper($: EngineInterface, patch: Partial<HelperStatus>): Promise<void> {
  await update($, helperAtom, h => ({ ...h, ...patch }))
}

// The module scan resolves an atom only in the file that declares it: other modules go through these.
export function readHelper($: EngineInterface): Promise<HelperStatus> {
  return read($, helperAtom)
}

export function slices($: EngineInterface): Promise<Record<string, SliceJob>> {
  return read($, slicesAtom)
}

// Keeps the four newest jobs: a job seen again keeps its place, a new one goes last, the oldest are dropped.
export async function putSlice($: EngineInterface, job: SliceJob): Promise<void> {
  await update($, slicesAtom, all => {
    const next = { ...all, [job.jobId]: job }
    const ids = Object.keys(next)
    for (const id of ids.slice(0, Math.max(0, ids.length - KEEP_SLICES))) delete next[id]
    return next
  })
}

const LOST = { code: 'helper_gone', message: 'le helper a redémarré, la découpe est perdue' }

// A job that was running when its helper went away will never report again: show it as failed.
export function lostJob(j: SliceJob): SliceJob {
  return { ...j, state: 'failed', error: LOST, result: null }
}

export async function failRunningSlices($: EngineInterface): Promise<void> {
  await update($, slicesAtom, all => Object.fromEntries(Object.entries(all).map(([k, j]) => [k, j.state === 'running' ? lostJob(j) : j])))
}

export function prints($: EngineInterface): Promise<Record<string, PrintTask>> {
  return read($, printsAtom)
}

export function watchState($: EngineInterface): Promise<WatchState> {
  return read($, watchAtom)
}

// Keeps the two newest prints: one seen again keeps its place.
export async function putPrint($: EngineInterface, t: PrintTask): Promise<void> {
  await update($, printsAtom, all => {
    const next = { ...all, [t.printId]: t }
    const ids = Object.keys(next)
    for (const id of ids.slice(0, Math.max(0, ids.length - KEEP_PRINTS))) delete next[id]
    return next
  })
}

const PRINT_LOST = { code: 'helper_gone', message: 'le helper s’est arrêté' }

// A print whose helper went away while it was still uploading never sent project_file: nothing was started.
// One that was sending is unknown: the message says so instead of claiming it did not start.
export async function failRunningPrints($: EngineInterface): Promise<void> {
  await update($, printsAtom, all =>
    Object.fromEntries(
      Object.entries(all).map(([k, t]) => [
        k,
        t.phase === 'uploading' ? { ...t, phase: 'failed' as const, error: { ...PRINT_LOST, message: 'envoi interrompu, rien n’a été lancé' } }
        : t.phase === 'sending' ? { ...t, phase: 'failed' as const, error: { ...PRINT_LOST, message: 'envoi interrompu, état inconnu : regarde l’imprimante' } }
        : t,
      ]),
    ),
  )
}

export async function snapshot(
  $: EngineInterface,
): Promise<{ printers: Record<string, PrinterState>; helper: HelperStatus; tick: number; slices: Record<string, SliceJob>; prints: Record<string, PrintTask>; watch: WatchState }> {
  const [printers, helper, tick, jobs, sent, watch] = await Promise.all([
    read($, printersAtom), read($, helperAtom), read($, tickAtom), read($, slicesAtom), read($, printsAtom), read($, watchAtom),
  ])
  return { printers, helper, tick, slices: jobs, prints: sent, watch }
}

export function setTick($: EngineInterface, t: number): Promise<unknown> {
  return update($, tickAtom, () => t)
}

// A new supervisor generation: the returned check is false once a newer one started. The generation is a token
// written once and compared as written, so two overlapping boots cannot both read the same counter back.
let genCounter = 0
export async function newGeneration($: EngineInterface): Promise<() => Promise<boolean>> {
  const n = (genCounter = (genCounter + 1) % 1000)
  const token = (await $.clock.now()) * 1000 + n
  await update($, genAtom, () => token)
  return async () => (await read($, genAtom)) === token
}

export const TICK_MS = 5_000
// A tick older than this is frozen (a stopped ticker): the clock is read instead, so "online" never outlives it.
export const STALE_TICK_MS = 3 * TICK_MS

// One interval per module: a second session.start in the same module (a /clear) replaces it, never stacks it.
let ticker: { cancel: () => void } | null = null
export function armTicker($: EngineInterface, onTick?: () => Promise<void>): void {
  ticker?.cancel()
  ticker = $.clock.every(TICK_MS, () => {
    void (async () => {
      await setTick($, await $.clock.now())
      await refreshStatus($)
      if (onTick) await onTick().catch(() => {})
    })().catch(() => {})
  })
}

// Watch state writes go through here: the module scan resolves an atom only in the file that declares it.
export async function updateWatch($: EngineInterface, fn: (w: WatchState) => WatchState): Promise<void> {
  await update($, watchAtom, fn)
}
