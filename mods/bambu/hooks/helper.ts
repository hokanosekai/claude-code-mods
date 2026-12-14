// Runs bambu-helper as a held child and supervises it: restart with backoff, give up after 5 exits in 5 minutes.
import type { ChildPiece, EngineInterface } from 'claude-code'

import type { HelperPhase } from '../types'
import { type HelperEvent, PROTOCOL, lineBuffer, parseLine } from './proto'
import { clean, mask } from './sanitize'

export type Launch = { argv: string[]; env: Record<string, string> }

export type SupervisorHooks = {
  isCurrent: () => Promise<boolean> // false once a newer session.start took over
  verify: () => Promise<boolean> // hash check right before each start
  onPhase: (phase: HelperPhase, detail: string | null) => Promise<void>
  onEvent: (ev: HelperEvent) => Promise<void>
}

// The live child's token, for the code that talks to it or stops it. onClose runs before the child is released.
// onOpen returns false to refuse the child (it is closed at once and never reported as live).
export type ChildLink = { onOpen?: (token: string) => void | boolean | Promise<void | boolean>; onClose?: (token: string) => void }

type RunResult = { exit: { code: number | null; signal: string | null }; lastStderr: string; stopped: string | null }

const WINDOW_MS = 300_000
const MAX_CRASHES = 5

// One life of the child. onEvent may return { stop } with a reason to end it early. A throw inside onEvent is the
// mod's own fault, not the child's: it is dropped and the loop keeps reading. The token is always released.
export async function runOnce(
  $: EngineInterface,
  launch: Launch,
  onEvent: (ev: HelperEvent) => Promise<void | { stop: string }>,
  secrets: readonly string[],
  link: ChildLink = {},
): Promise<RunResult> {
  const { token } = await $.process.open({ argv: launch.argv, env: launch.env })
  const push = lineBuffer()
  const pushErr = lineBuffer()
  let lastStderr = ''
  // Masking runs on whole lines: a secret split across two pieces is whole again by then.
  const errLines = (lines: string[]) => {
    const last = lines[lines.length - 1]
    if (last !== undefined) lastStderr = clean(mask(last, secrets), 200)
  }
  try {
    // A refused child (its supervisor was superseded while it started) must not overwrite the live token.
    if ((await link.onOpen?.(token)) === false) return { exit: { code: null, signal: null }, lastStderr, stopped: 'superseded' }
    for (;;) {
      const piece: ChildPiece = await $.process.read({ token })
      if ('exit' in piece) {
        errLines(pushErr('\n')) // the unterminated rest, if any
        return { exit: piece.exit, lastStderr, stopped: null }
      }
      if (!('text' in piece)) continue
      if (piece.stream === 'stderr') {
        errLines(pushErr(piece.text))
        continue
      }
      for (const line of push(piece.text)) {
        const ev = parseLine(line)
        if (!ev) continue
        let r: void | { stop: string }
        try {
          r = await onEvent(ev)
        } catch {
          continue
        }
        if (r && 'stop' in r) return { exit: { code: null, signal: null }, lastStderr, stopped: r.stop }
      }
    }
  } catch (err) {
    return { exit: { code: null, signal: null }, lastStderr: lastStderr || clean(mask(String(err), secrets), 200), stopped: null }
  } finally {
    link.onClose?.(token)
    await $.process.close({ token }).catch(() => {})
  }
}

export async function supervise($: EngineInterface, launch: Launch, secrets: readonly string[], h: SupervisorHooks, link: ChildLink = {}): Promise<void> {
  let crashes: number[] = []
  for (;;) {
    if (!(await h.isCurrent())) return
    if (!(await h.verify())) {
      await h.onPhase('failed', 'hash du helper invalide, rien n’est exécuté')
      return
    }
    await h.onPhase('starting', null)
    if (!(await h.isCurrent())) return // superseded while announcing the start
    let superseded = false
    let res: RunResult
    try {
      res = await runOnce($, launch, async ev => {
        // A newer supervisor owns the printer now: stop this child and deliver nothing more.
        if (!(await h.isCurrent())) {
          superseded = true
          return { stop: 'superseded' }
        }
        if (ev.t === 'hello') {
          if (ev.protocol !== PROTOCOL) return { stop: `protocole ${ev.protocol}, attendu ${PROTOCOL}` }
          await h.onPhase('running', ev.version)
        }
        await h.onEvent(ev)
      }, secrets, { onOpen: async t => ((await h.isCurrent()) ? link.onOpen?.(t) : false), onClose: link.onClose })
    } catch (err) {
      res = { exit: { code: null, signal: null }, lastStderr: clean(mask(String(err), secrets), 200), stopped: null }
    }
    if (superseded || res.stopped === 'superseded') return
    if (res.stopped !== null) {
      await h.onPhase('incompatible', res.stopped)
      return
    }
    if (!(await h.isCurrent())) return
    const now = await $.clock.now()
    crashes = [...crashes.filter(t => now - t < WINDOW_MS), now]
    if (crashes.length >= MAX_CRASHES) {
      await h.onPhase('failed', res.lastStderr || `code ${res.exit.code ?? res.exit.signal ?? '?'}`)
      return
    }
    const wait = Math.min(30_000, 1000 * 2 ** (crashes.length - 1))
    await h.onPhase('starting', `redémarrage dans ${wait / 1000}s`)
    await $.clock.sleep(wait)
  }
}
