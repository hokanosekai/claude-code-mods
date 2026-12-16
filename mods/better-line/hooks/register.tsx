// better-line: one status line above the prompt.
// Forked from usage-meter by Hamza Zafar (hamzafer/claude-code-mods, MIT), commit 22f830d.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderElement, Timer } from 'claude-code'

import type { Sample, Snapshot } from '../types'
import { SEPARATOR, fit } from './layout'
import type { Part, Segment } from './layout'
import { buildSegments } from './segments'
import { readUsage, refresh, refreshRepo } from './sources'
import type { Report } from './sources'
import { addSample } from './usage'

const TICK_MS = 30_000

// Held by the host, so they survive a hot reload of this file.
const snapshot = atom({ plugin: 'better-line', key: 'snapshot' } as const, { windows: [] } as Snapshot)
const tick = atom({ plugin: 'better-line', key: 'tick' } as const, 0)
const effort = atom({ plugin: 'better-line', key: 'effort' } as const, null as string | null)
const samples = atom({ plugin: 'better-line', key: 'samples' } as const, [] as Sample[])

// Each read of a field takes a ticket from its counter before it awaits and writes only if no newer
// read or write took one since: a stale result (a slow load under a newer pulse or measurement) is dropped.
const gen = { repo: 0, model: 0, usage: 0 }
const failing = new Set<string>() // sources whose failure is already in the debug log
let noRepoCwd: string | undefined // the folder where the last look found no repository
let pulsing = false // a pulse is still reading: the next tick skips

// One debug line when a source starts failing, none while it keeps failing, one again after it recovers.
const report = ($: EngineInterface): Report => (source, error) => {
  if (error === null) {
    failing.delete(source)
  } else if (!failing.has(source)) {
    failing.add(source)
    try {
      $.ui.log(`better-line: ${source} source failed: ${error instanceof Error ? error.message : String(error)}`, { to: 'debug' })
    } catch {
      // logging must not fail the source
    }
  }
}

async function folder($: EngineInterface): Promise<string | undefined> {
  try {
    return await $.session.cwd()
  } catch {
    return undefined
  }
}

// A repo read that rejected is not "no repository": only a clean answer of none stops the retries.
function watching($: EngineInterface) {
  const inner = report($)
  const state = { repoFailed: false }
  const watched: Report = (source, error) => {
    if (source === 'repo') state.repoFailed = error !== null
    inner(source, error)
  }
  return { watched, state }
}

// Recomputes every segment source, each on its own; a failing one is simply absent.
async function load($: EngineInterface) {
  // Tickets: a newer read of the same fields (another load, a pulse, a measurement) makes this one stale.
  const t = { repo: ++gen.repo, model: ++gen.model, usage: gen.usage }
  const cwd = await folder($)
  const { watched, state } = watching($)
  const next = await refresh($, watched)
  if (t.repo === gen.repo) noRepoCwd = next.repo || state.repoFailed ? undefined : cwd
  await update($, snapshot, snap => ({
    ...snap,
    ...(t.repo === gen.repo ? { repo: next.repo } : {}),
    ...(t.model === gen.model ? { model: next.model } : {}),
    ...(t.usage === gen.usage ? { windows: next.windows, contextPercent: next.contextPercent, costUsd: next.costUsd } : {}),
  }))
  if (t.usage === gen.usage && next.windows.length > 0) await sample($, next.windows)
}

// Keeps the 5h readings the ETA is projected from.
async function sample($: EngineInterface, windows: Snapshot['windows']) {
  const now = await $.clock.now()
  await update($, samples, list => addSample(list, windows, now))
}

// Every 30 s: the git state, and a redraw so the reset countdowns move.
async function pulse($: EngineInterface) {
  if (pulsing) return // the previous pulse is still reading
  pulsing = true
  try {
    const cwd = await folder($)
    // No repository last time and the same folder: nothing new to find until the next turn end.
    if (cwd === undefined || cwd !== noRepoCwd) {
      const t = ++gen.repo
      const { watched, state } = watching($)
      const repo = await refreshRepo($, watched)
      if (t === gen.repo) {
        noRepoCwd = repo || state.repoFailed ? undefined : cwd
        await update($, snapshot, snap => ({ ...snap, repo }))
      }
    }
    await update($, tick, n => n + 1)
  } finally {
    pulsing = false
  }
}

// The parts of the line in order, a separator between segments.
function cells(segments: Segment[]): Part[] {
  return segments.flatMap((s, i) => (i > 0 ? [{ text: SEPARATOR }, ...s.parts] : s.parts))
}

export const register: Register = on => {
  // A hot reload needs nothing here: the host cancels the old environment's timers, runs
  // session.start again for the reloaded plugin (so the timer and the first load come back),
  // and keeps the atoms. A mod has no register-time $ to start them any earlier.
  let timer: Timer | undefined // one timer, even if session.start fires again

  on('session.start', async ($, e, next) => {
    const result = await next(e)
    timer?.cancel()
    timer = $.clock.every(TICK_MS, () => {
      void pulse($).catch(() => {})
    })
    await update($, effort, () => null).catch(() => {}) // a new session has made no request yet
    await load($).catch(() => {})
    return result
  })

  // End of a turn of the main conversation: model, usage, git and cost may all have moved.
  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId === undefined) await load($).catch(() => {})
    return result
  })

  // The effort of the main loop's request, the only place a mod can read it (no $.session.effort).
  // Absent on a model without effort, a number for a token budget: neither is shown.
  // An observer: whatever it does, the request goes on untouched.
  on('turn.step', async function* ($, e, next) {
    try {
      if (e.agentId === undefined) {
        const level = typeof e.effort === 'string' ? e.effort : null
        if ((await read($, effort)) !== level) await update($, effort, () => level)
      }
    } catch {
      // the effort stays as it was
    }
    return yield* next(e)
  })

  // The measurement already carries context, windows and cost: no call needed.
  on('session.measure', async ($, e, next) => {
    const result = await next(e)
    try {
      const reading = readUsage(e)
      gen.usage++
      await update($, snapshot, snap => ({ ...snap, ...reading }))
      await sample($, reading.windows)
    } catch {
      // the line keeps its last reading
    }
    return result
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const rest = await next(e) // what other mods and Claude Code draw here stays
    try {
      await read($, tick) // redraws on each tick
      const snap = await read($, snapshot)
      const level = await read($, effort)
      const history = await read($, samples)
      if (e.props.hasSurvey) return rest

      const segments = fit(buildSegments(snap, level, await $.clock.now(), history), e.props.bodyColumns - 2)
      if (segments.length === 0) return rest

      const { Box, Text } = $.ui.resolve(e)
      const mine = (
        <Box flexDirection="row" paddingX={1}>
          {cells(segments).map((p, i) => (
            <Text key={String(i)} color={p.color} dimColor={p.dim} wrap="truncate">
              {p.text}
            </Text>
          ))}
        </Box>
      )
      const column: RenderElement = {
        type: 'Box',
        props: { key: 'better-line', flexDirection: 'column' },
        children: rest ? [mine, rest] : [mine], // above what other mods and Claude Code draw here
      }
      return column
    } catch {
      return rest // no line this time, the host's band intact
    }
  })
}
