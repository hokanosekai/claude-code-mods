// Print watch: turns the printer's state changes into a few fixed wake-up messages for Claude.
// Rules (spec 6): codes and numbers only, never a string that came from the printer or a file; each event at most once
// per print (HMS codes: once per 5 minutes); a busy session gets them one at a time, later; no message without an
// interactive session or when notify_claude is off. The detection is pure (`detect`), the delivery is `flush`.
import type { EngineInterface } from 'claude-code'

import type { PrinterState, Wake, WakeKind, WatchState } from '../types'
import { SLICE_ID } from './repliesActions'
import { printer, updateWatch } from './state'

// layer_num counts from 1: the first layer is done when the printer reports the second. To be confirmed on the real
// printer in Task C7 (the capture records layer_num over a print).
export const FIRST_LAYER_AT = 2
export const HMS_WINDOW_MS = 5 * 60_000
export const START_TIMEOUT_MS = 60_000
export const OWN_PAUSE_MS = 60_000
// A wake-up submitted but followed by no turn.start or turn.complete: the session is not really busy.
export const TURN_TIMEOUT_MS = 60_000

const FREE = ['IDLE', 'FINISH', 'FAILED', 'UNKNOWN']
const STARTED = ['PREPARE', 'RUNNING']
const KEEP_RECENT = 3
const PROGRESS: readonly WakeKind[] = ['first_layer', 'paused', 'connection_lost']

export const shortJob = (id: string | null): string | null => (id !== null && SLICE_ID.test(id) ? id.slice(0, 10) : null)

export type Detected = { next: WatchState; wakes: Wake[]; startWarning: boolean }

export function detect(w: WatchState, prev: PrinterState | null, cur: PrinterState, now: number): Detected {
  let n: WatchState = { ...w, fired: { ...w.fired }, queue: [...w.queue], recent: [...w.recent] }
  const wakes: Wake[] = []
  const state = cur.job.state
  const was = prev?.job.state ?? 'UNKNOWN'
  let startWarning = false

  if (!n.active && STARTED.includes(state)) {
    n = { ...n, run: n.run + 1, active: true, startedAt: now, fired: {}, ownPauseAt: n.ownPauseAt }
  }
  const make = (kind: WakeKind, code: string | null = null): Wake => ({
    kind, run: n.run, code, job: n.job, percent: cur.job.percent === null ? null : Math.round(cur.job.percent),
    layer: cur.job.layer === null ? null : Math.round(cur.job.layer), elapsedMin: n.startedAt === null ? null : Math.max(0, Math.round((now - n.startedAt) / 60_000)),
  })
  // key: dedup key; windowMs: when set the event may fire again after that long, otherwise once per print.
  const fire = (key: string, w2: Wake, windowMs?: number) => {
    const at = n.fired[key]
    if (at !== undefined && (windowMs === undefined || now - at < windowMs)) return
    n.fired[key] = now
    wakes.push(w2)
  }

  if (n.active) {
    if (STARTED.includes(state)) n.startedSentAt = null
    if (state === 'RUNNING' && cur.job.layer !== null && cur.job.layer >= FIRST_LAYER_AT) fire('first_layer', make('first_layer'))
    for (const e of cur.errors) {
      if (prev?.errors.some(p => p.code === e.code)) continue // already there: not a new error
      fire(`error:${e.code}`, make('error', e.code), HMS_WINDOW_MS)
    }
    const ownPause = n.ownPauseAt !== null && now - n.ownPauseAt < OWN_PAUSE_MS
    if (was === 'RUNNING' && state === 'PAUSE' && !ownPause) fire('paused', make('paused'), HMS_WINDOW_MS)
    if (cur.connection === 'offline' || cur.connection === 'stale') fire('connection_lost', make('connection_lost'))
    if (state === 'FINISH') fire('finish', make('finish'))
    if (state === 'FAILED') fire('failed', make('failed'))
    if (FREE.includes(state) && state !== 'UNKNOWN') n = { ...n, active: false, job: null, startedAt: null }
  }
  if (n.startedSentAt !== null && now - n.startedSentAt >= START_TIMEOUT_MS && !STARTED.includes(state)) {
    startWarning = true
    n.startedSentAt = null
  }

  // A final event replaces the progress ones still waiting for their turn.
  if (wakes.some(x => x.kind === 'finish' || x.kind === 'failed')) n.queue = n.queue.filter(x => !PROGRESS.includes(x.kind))
  n.queue.push(...wakes)
  for (const x of wakes) n.recent = [...n.recent, { kind: x.kind, at: now }].slice(-KEEP_RECENT)
  return { next: n, wakes, startWarning }
}

const NAME: Record<WakeKind, string> = {
  first_layer: 'PREMIERE_COUCHE', error: 'ERREUR', paused: 'PAUSE', finish: 'FINISH', failed: 'FAILED', connection_lost: 'CONNEXION_PERDUE',
  print_failed: 'ECHEC_AVANT_DEMARRAGE',
}
const num = (v: number) => String(Math.max(0, Math.min(100_000, Math.trunc(v))))
const hm = (min: number) => `${Math.floor(min / 60)}h${String(min % 60).padStart(2, '0')}`

// The only text a wake-up can carry: a fixed event name and a few fields, each an enumerated word or a number.
export function render(w: Wake): string {
  const parts = [`[bambu] événement=${NAME[w.kind]}`]
  if (w.kind === 'error') parts.push(`code=${w.code !== null && /^[0-9A-F_]{4,24}$/.test(w.code) ? w.code : 'inconnu'}`)
  if (w.kind === 'print_failed') parts.push(`code=${w.code !== null && /^[a-z_]{3,24}$/.test(w.code) ? w.code : 'inconnu'}`)
  parts.push(`job=${shortJob(w.job) ?? '-'}`)
  if (w.percent !== null) parts.push(`progression=${num(Math.min(100, w.percent))}`)
  if (w.kind === 'first_layer' && w.layer !== null) parts.push(`couche=${num(w.layer)}`)
  if ((w.kind === 'finish' || w.kind === 'failed') && w.elapsedMin !== null) parts.push(`durée=${hm(Math.trunc(w.elapsedMin))}`)
  return parts.join(' ')
}
export const FIXED = /^\[bambu\] événement=[A-Z_]+( (code|job|progression|couche|durée)=[0-9A-Za-z_.-]+)*$/u

// Delivery switches, set by register.tsx: the notify_claude option, whether a person is at the prompt, and whether a
// model turn is running (the main loop's turn.start and turn.complete).
export const env = { notify: true, interactive: true, busy: false }

// Taken before the first await and released on every way out: two flushes never run side by side, so one free turn
// can never carry two wake-ups.
let flushing = false

// Bumped by every turn.start and turn.complete: a busy flag set by a submission is only cleared by the timeout when
// no turn event came since.
let busyEpoch = 0
export function turnEvent(busy: boolean): void {
  busyEpoch++
  env.busy = busy
}

// Submits the first waiting wake-up when the session is free. One per call: the next goes out when its turn completes.
export async function flush($: EngineInterface): Promise<void> {
  if (flushing || !env.notify || !env.interactive || env.busy) return
  flushing = true
  try {
    let next: Wake | undefined
    await updateWatch($, w => {
      next = w.queue[0]
      return next ? { ...w, queue: w.queue.slice(1) } : w
    })
    if (!next) return
    const msg = render(next)
    if (!FIXED.test(msg)) return // never reached: render only builds fixed text; the check is the last line of defense
    env.busy = true // the turn this starts; turn.complete frees it
    const epoch = ++busyEpoch
    // No turn event in time (the prompt was swallowed): free the flag so the next wake-up is not stuck behind it.
    void $.clock.sleep(TURN_TIMEOUT_MS).then(() => {
      if (env.busy && busyEpoch === epoch) {
        env.busy = false
        return flush($)
      }
    }).catch(() => {})
    const sent = next
    const putBack = async () => {
      env.busy = false
      await updateWatch($, w => ({ ...w, queue: [sent, ...w.queue] })).catch(() => {})
    }
    // Not awaited: a hook that awaits its own submission can hang. A refusal (a rejection, or a resolved `{ drop }`:
    // the prompt did not enter) puts the wake-up back in front and frees the session flag.
    void $.prompt.submit({ text: msg }).then(r => (typeof (r as { drop?: unknown } | undefined)?.drop === 'string' ? putBack() : undefined), putBack)
  } finally {
    flushing = false
  }
}

// Called on every state event: detect, store, warn, deliver.
export async function watchStep($: EngineInterface, prev: PrinterState | null, cur: PrinterState): Promise<void> {
  const now = await $.clock.now()
  let got: Detected | undefined
  await updateWatch($, w => {
    got = detect(w, prev, cur, now)
    // Nobody to wake: keep the events visible in the panel, never queue them.
    return env.notify && env.interactive ? got.next : { ...got.next, queue: [] }
  })
  if (got?.startWarning) {
    try { $.ui.toast('L’imprimante n’a pas démarré l’impression 60 s après l’envoi : regarde l’écran de l’imprimante.') } catch {}
  }
  if (got && got.wakes.length > 0) await flush($)
}

// The ticker's call: no state change, but the 60 s start check still has to run.
export async function watchTick($: EngineInterface): Promise<void> {
  const p = await printer($)
  if (p) await watchStep($, p, p)
}

// The mod started a print: the next one the printer reports is this one.
export async function beginWatch($: EngineInterface, sliceId: string): Promise<void> {
  await updateWatch($, w => ({ ...w, job: shortJob(sliceId) === null ? null : sliceId, active: false, startedSentAt: null }))
}

// project_file went out: if the printer does not start within START_TIMEOUT_MS, say so.
export async function noteSent($: EngineInterface): Promise<void> {
  const now = await $.clock.now()
  await updateWatch($, w => ({ ...w, startedSentAt: now }))
}

// The mod paused the print itself: that pause is not news.
export async function noteOwnPause($: EngineInterface): Promise<void> {
  const now = await $.clock.now()
  await updateWatch($, w => ({ ...w, ownPauseAt: now }))
}

// The pause was not sent after all: forget it.
export async function clearOwnPause($: EngineInterface): Promise<void> {
  await updateWatch($, w => ({ ...w, ownPauseAt: null }))
}

// A print that failed after the send started (upload, firmware, unknown state): a fixed wake-up, code only. The
// code is checked again by `render`; anything else reads as `inconnu`.
export async function notePrintFailed($: EngineInterface, code: string): Promise<void> {
  if (!env.notify || !env.interactive) return
  const now = await $.clock.now()
  const w: Wake = { kind: 'print_failed', run: 0, code, percent: null, layer: null, elapsedMin: null, job: null }
  await updateWatch($, s => ({
    ...s, queue: [...s.queue, { ...w, run: s.run, job: s.job }], recent: [...s.recent, { kind: 'print_failed' as const, at: now }].slice(-KEEP_RECENT),
  }))
  await flush($)
}
