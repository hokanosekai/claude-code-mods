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

type RunResult = { exit: { code: number | null; signal: string | null }; lastStderr: string; stopped: string | null }

const WINDOW_MS = 300_000
const MAX_CRASHES = 5

// One life of the child. onEvent may return { stop } with a reason to end it early (incompatible protocol).
export async function runOnce(
  $: EngineInterface,
  launch: Launch,
  onEvent: (ev: HelperEvent) => Promise<void | { stop: string }>,
  secrets: readonly string[],
): Promise<RunResult> {
  const { token } = await $.process.open({ argv: launch.argv, env: launch.env })
  const push = lineBuffer()
  let lastStderr = ''
  try {
    for (;;) {
      const piece: ChildPiece = await $.process.read({ token })
      if ('exit' in piece) return { exit: piece.exit, lastStderr, stopped: null }
      if (!('text' in piece)) continue
      if (piece.stream === 'stderr') {
        const lines = piece.text.split('\n').map(l => l.trim()).filter(Boolean)
        if (lines.length > 0) lastStderr = clean(mask(lines[lines.length - 1]!, secrets), 200)
        continue
      }
      for (const line of push(piece.text)) {
        const ev = parseLine(line)
        if (!ev) continue
        const r = await onEvent(ev)
        if (r && 'stop' in r) {
          await $.process.close({ token }).catch(() => {})
          return { exit: { code: null, signal: null }, lastStderr, stopped: r.stop }
        }
      }
    }
  } catch (err) {
    await $.process.close({ token }).catch(() => {})
    return { exit: { code: null, signal: null }, lastStderr: lastStderr || clean(mask(String(err), secrets), 200), stopped: null }
  }
}

export async function supervise($: EngineInterface, launch: Launch, secrets: readonly string[], h: SupervisorHooks): Promise<void> {
  let crashes: number[] = []
  for (;;) {
    if (!(await h.isCurrent())) return
    if (!(await h.verify())) {
      await h.onPhase('failed', 'hash du helper invalide, rien n’est exécuté')
      return
    }
    await h.onPhase('starting', null)
    if (!(await h.isCurrent())) return // superseded while announcing the start
    let res: RunResult
    try {
      res = await runOnce($, launch, async ev => {
        if (ev.t === 'hello') {
          if (ev.protocol !== PROTOCOL) return { stop: `protocole ${ev.protocol}, attendu ${PROTOCOL}` }
          await h.onPhase('running', ev.version)
        }
        await h.onEvent(ev)
      }, secrets)
    } catch (err) {
      res = { exit: { code: null, signal: null }, lastStderr: clean(mask(String(err), secrets), 200), stopped: null }
    }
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
    await $.clock.sleep(Math.min(30_000, 1000 * 2 ** (crashes.length - 1)))
  }
}
