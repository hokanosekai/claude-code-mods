// remind: dated reminders kept in Claude's context until done.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import { type Gate, onCompact, onPromptSubmit } from './inject'
import { onCommand, onPaneRender, refreshPanelIfOpened } from './panel'
import { refreshStatus } from './status'
import { attach, fireRegister, registerTools } from './tools'
import { dayKey, systemLocal } from './time'

const TICK_MS = 60_000

// Held by the host, so the gate survives a hot reload of this file.
const gateAtom = atom({ plugin: 'remind', key: 'gate' } as const, { lastDay: null, forced: false } as Gate, { shape: 'v1' })

// One live gate object (the injection claims it in a synchronous step, so concurrent submits must share
// it), written through to the atom after each use. The module is reloaded with the plugin, the atom is not.
let gateP: Promise<Gate> | undefined

// Never rejects: an unreadable atom starts a fresh gate, and a failed read is not cached.
function gateOf($: EngineInterface): Promise<Gate> {
  gateP ??= read($, gateAtom).then(
    g => ({ ...g }),
    () => {
      gateP = undefined
      return { lastDay: null, forced: false }
    },
  )
  return gateP
}

async function persist($: EngineInterface, g: Gate): Promise<void> {
  await update($, gateAtom, () => ({ lastDay: g.lastDay, forced: g.forced })).catch(() => {})
}

// Bumped at every session.start: a timer of an earlier start (a hot reload keeps this atom but not the
// module's variables) sees a newer number and stops doing anything.
const tickGen = atom({ plugin: 'remind', key: 'tickGen' } as const, 0, { shape: 'v1' })
let lastDay: string | null = null // module copy: a reload resets it, and session.start sets it again
let armed = false // this module has a timer running

// Every minute: keep an opened panel current, and refresh the status when the local day changed.
async function tick($: EngineInterface, gen: number): Promise<void> {
  if ((await read($, tickGen)) !== gen) return
  const today = dayKey(await $.clock.now(), systemLocal)
  await refreshPanelIfOpened($)
  if (today !== lastDay) {
    lastDay = today
    await refreshStatus($)
  }
}

// Arms the one timer of this module for generation `gen`.
async function arm($: EngineInterface, gen: number): Promise<void> {
  lastDay = dayKey(await $.clock.now(), systemLocal)
  armed = true
  $.clock.every(TICK_MS, () => {
    void tick($, gen).catch(() => {})
  })
}

// A hot reload cancels the old timers and gives this module fresh variables, but runs session.start again
// only for the reloaded plugin's next session: until then there is no timer. The first prompt re-arms it,
// under a bumped generation so a timer of the old module, should one survive, stops acting.
async function rearm($: EngineInterface): Promise<void> {
  if (armed) return
  armed = true // claimed first: concurrent prompts arm once
  try {
    await update($, tickGen, n => n + 1)
    await arm($, await read($, tickGen))
  } catch {
    armed = false
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const result = await next(e)
    registerTools($)
    fireRegister($, 'command remind', () =>
      $.command.register({
        name: 'remind',
        description: 'Dated reminders: list, add, done, snooze, rm, restore',
        argumentHint: '[list|add|done|snooze|rm|restore] ...',
      }),
    )
    try {
      await refreshStatus($)
    } catch {}
    try {
      await update($, tickGen, n => n + 1)
      await arm($, await read($, tickGen))
    } catch {}
    return result
  })

  attach(on)

  on('prompt.submit', async ($, e, next) => {
    await rearm($).catch(() => {})
    let g: Gate
    try {
      g = await gateOf($)
    } catch {
      return next(e) // fail soft: no gate, the event goes through unchanged
    }
    try {
      return await onPromptSubmit($, e, next, g, systemLocal)
    } finally {
      await persist($, g)
      await refreshPanelIfOpened($).catch(() => {}) // the status was refreshed by onPromptSubmit
    }
  })

  on('session.compact', async ($, e, next) => {
    let g: Gate
    try {
      g = await gateOf($)
    } catch {
      return next(e) // fail soft: no gate, the event goes through unchanged
    }
    try {
      return await onCompact($, e, next, g)
    } finally {
      await persist($, g)
    }
  })

  // runCommand refuses non-user origins; the panel entry opens the pane or answers the list text.
  on('command.run', { command: 'remind' }, async ($, e) => onCommand($, e))

  on('ui.render', { component: 'Pane' }, onPaneRender)
}
