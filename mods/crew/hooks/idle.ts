// Idle close of ephemerals: an x- session that completed or started no turn for ephemeral_idle_min, and is not
// mid-turn, ends through the same path as a requested close. Last activity lives in memory only.
import type { Config } from './config'
import { runExit } from './exit'
import { isMine, KEY, type Entry } from './registry'
import { who } from './status'

let last: number | null = null
let inTurn = false
export const resetIdle = () => void ((last = null), (inTurn = false))

async function nowOf($: any): Promise<number> {
  return Number(await $.clock.now())
}

// Session start, or any moment the delay should count from.
export async function touchIdle($: any): Promise<void> {
  try {
    last = await nowOf($)
  } catch {
    // the next event or tick sets it
  }
}

// turn.start and turn.complete. Only the main loop (no agentId) decides busy; a subagent's turn is activity.
export async function noteTurn($: any, kind: 'start' | 'complete', e: { agentId?: string } | undefined): Promise<void> {
  try {
    if (!e || e.agentId === undefined) inTurn = kind === 'start'
    await touchIdle($)
  } catch {
    // a hook never throws
  }
}

// Never throws. Configured scopes, the lead and sessions outside the crew are never closed here.
export async function exitIfIdle($: any, cfg: Config | null): Promise<void> {
  try {
    const min = cfg?.ephemeralIdleMin
    if (!min || min <= 0 || inTurn) return
    const now = await nowOf($)
    if (last === null) {
      last = now
      return
    }
    if (now - last < min * 60_000) return
    const o = await who($)
    if (!o) return
    const keys: string[] = (await $.store.keys()).filter((k: string) => k.startsWith(KEY.prefix))
    for (const k of keys) {
      const e = (await $.store.get(k)) as Entry | undefined
      if (e && e.state === 'live' && e.kind === 'ephemeral' && isMine(e, o)) {
        await runExit($, `${e.scope} idle for ${min} min, closing`)
        return
      }
    }
  } catch {
    // the next tick tries again
  }
}
