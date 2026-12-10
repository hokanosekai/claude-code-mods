// Daily injection of due reminders into Claude's context through prompt.submit. The gate lives in the
// caller (register wires it to a host atom so a hot reload keeps it); this module only reads and writes it.
import type { EngineInterface, PromptSubmitResult, SessionCompactResult } from 'claude-code'

import { errorBlock, injectBlock } from './render'
import { active } from './select'
import { configDir, load } from './store'
import { sessionCwd } from './paths'
import { type Local, dayKey } from './time'
import { refreshStatus } from './status'

export type Gate = { lastDay: string | null; forced: boolean }

// The types give no way to keep a model from invoking a registered command, or to tell it from the person
// in a prompt: only these origins are the user's own. Shared by the command gate and the daily injection.
export const USER_ORIGINS: ReadonlySet<string> = new Set(['composer', 'bridge', 'sdk'])

export function shouldInject(g: Gate, originKind: string, todayKey: string): boolean {
  return USER_ORIGINS.has(originKind) && (g.lastDay === null || g.lastDay !== todayKey || g.forced)
}

// null: nothing to add. undefined: could not read the file, the day is not consumed.
async function blockFor($: EngineInterface, now: number, L: Local): Promise<string | null | undefined> {
  try {
    const loaded = await load($)
    if (loaded.kind === 'missing') return null
    if (loaded.kind === 'error') return undefined
    if (loaded.kind === 'ok') return injectBlock(active(loaded.file, now, await sessionCwd($), L), L)
    if (loaded.kind !== 'corrupt' && loaded.kind !== 'tooNew') return undefined
    return errorBlock(loaded.kind, `${await configDir($)}/reminders.json`)
  } catch {
    return undefined
  }
}

export async function onCompact(_$: EngineInterface, e: any, next: (e: any) => Promise<unknown>, gate: Gate): Promise<SessionCompactResult> {
  const r = (await next(e)) as SessionCompactResult
  if (!(r as any)?.skip && !e.agentId && e.trigger !== 'precompute') gate.forced = true
  return r
}

// Fail open: whatever goes wrong, the prompt goes through unchanged (a throw from next propagates).
// The gate is claimed in one synchronous step after the clock read, so two concurrent submits cannot both
// inject; it is rolled back when nothing was injected for lack of a read, or when the prompt is dropped.
export async function onPromptSubmit($: EngineInterface, e: any, next: (e: any) => Promise<unknown>, gate: Gate, L: Local): Promise<PromptSubmitResult> {
  let out = e
  let prev: Gate | null = null
  try {
    const now = await $.clock.now()
    const today = dayKey(now, L)
    if (!e.command && shouldInject(gate, e.origin?.kind, today)) {
      prev = { ...gate }
      gate.lastDay = today
      gate.forced = false
      const block = await blockFor($, now, L)
      if (block === undefined) {
        Object.assign(gate, prev)
        prev = null
      } else if (block !== null) out = { ...e, context: [...(e.context ?? []), block] }
    }
  } catch {
    if (prev) Object.assign(gate, prev)
    prev = null
    out = e
  }
  try {
    const r = (await next(out)) as PromptSubmitResult
    if (prev && (r as any)?.drop !== undefined) Object.assign(gate, prev)
    return r
  } catch (err) {
    if (prev) Object.assign(gate, prev)
    throw err
  } finally {
    await refreshStatus($, L)
  }
}
