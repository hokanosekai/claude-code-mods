// openspace: report this session's activity to the local openspaced daemon. Observes only: every event goes on untouched.
import type { Register } from 'claude-code'

import type { Body, Limit } from '../shared/wire'
import { commandText } from './command'
import { limitsOf } from './limits'
import { flush, Outbox, type Ctx } from './send'
import { repoName } from './repo'
import { Tracker } from './tracker'

const FLUSH_MS = 250
const HB_MS = 15_000
const REPO_BUDGET_MS = 300 // how long the .git walk may take before the session is announced with the folder name
export const ASK_GRACE_MS = 1200 // how long a checked ask may stay silent before it counts as a dialog

let ctx: Ctx | null = null
let commandRegistered = false
const graceTimers = new Map<string, { cancel: () => void }>()
const looked = new Set<string>() // agent ids already looked up in $.agent.list(), once each

function portOf(options: any): number {
  const n = Number(options?.port ?? 7477)
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : 7477
}

async function guard(f: () => Promise<void>): Promise<void> {
  try {
    await f()
  } catch {
    // reporting must never disturb the session
  }
}

async function readToken($: any): Promise<string> {
  try {
    const dir = (await $.env.get('CLAUDE_CONFIG_DIR')) || `${await $.env.get('HOME')}/.claude`
    return String(await $.fs.read(`${dir}/openspace/token`)).trim()
  } catch {
    return ''
  }
}

async function sidOf($: any): Promise<string> {
  try {
    const id = await $.session.id()
    if (id) return String(id)
  } catch {
    // fall through to the hook env
  }
  try {
    return String((await $.process.hookEnv())?.CLAUDE_CODE_SESSION_ID ?? '')
  } catch {
    return ''
  }
}

async function usageOf($: any): Promise<{ cost: number; ctxTokens?: number; ctxWindow?: number; limits: Limit[] }> {
  try {
    const u = await $.session.usage()
    return { cost: Number(u?.cost?.usd ?? 0) || 0, ctxTokens: u?.context?.tokens, ctxWindow: u?.context?.window, limits: limitsOf(u) }
  } catch {
    return { cost: 0, limits: [] }
  }
}

// Synchronous on purpose: the event and its push stay in order, with the session id cached at boot and refreshed by the heartbeat.
function emit(bodies: (Body | null)[]): void {
  if (!ctx) return
  for (const b of bodies) ctx.outbox.push(ctx.sid, b)
  // a candidate that went (ran, judged, ended, stepped, promoted) takes its grace timer with it
  for (const [id, t] of [...graceTimers]) {
    if (ctx.tracker.isCandidate(id)) continue
    graceTimers.delete(id)
    t.cancel()
  }
}

function graceOver(id: string): void {
  graceTimers.delete(id)
  try {
    if (ctx) emit([ctx.tracker.promote(id)])
  } catch {
    // reporting must never disturb the session
  }
}

function ranNow(e: any): void {
  if (!ctx) return
  emit(ctx.tracker.ran(String(e?.tool_use_id ?? '')))
}

async function heartbeat($: any): Promise<void> {
  if (!ctx) return
  const u = await usageOf($)
  ctx.tracker.cost = u.cost
  if (u.ctxTokens !== undefined) ctx.tracker.ctxTokens = u.ctxTokens
  if (u.ctxWindow) ctx.tracker.ctxWindow = u.ctxWindow
  ctx.tracker.limits = u.limits
  ctx.sid = (await sidOf($)) || ctx.sid
  try {
    emit(ctx.tracker.reconcile(await $.agent.list()))
  } catch {
    // the agent set stays as it was
  }
  emit([ctx.tracker.heartbeat()])
}

async function boot($: any, e: any, options: any): Promise<void> {
  const pid = Number(String((await $.process.hookEnv())?.CLAUDE_PID ?? ''))
  if (!Number.isInteger(pid) || pid <= 0) return
  if (!ctx) {
    const c: Ctx = { tracker: new Tracker(), outbox: new Outbox(pid, Math.floor(Number(await $.clock.now()))), port: portOf(options), token: await readToken($), lastOk: null, flushing: false, sid: await sidOf($) }
    $.clock.every(FLUSH_MS, () => {
      void flush($, c)
    })
    $.clock.every(HB_MS, () => {
      void heartbeat($)
    })
    ctx = c
  }
  if (!commandRegistered) {
    commandRegistered = true
    $.command.register({ name: 'openspace', description: 'Status of the link to the openspace daemon', argumentHint: '' }).catch(() => {})
  }
  const label = (await $.env.get('CREW_SCOPE')) || (await $.env.get('OPENSPACE_LABEL')) || ''
  const cwd = String(e?.cwd ?? (await $.session.cwd()) ?? '')
  void announce($, cwd, label ? String(label) : undefined)
}

// The .git walk runs off the session.start path: the session body goes out when it resolves, or with the folder fallback after REPO_BUDGET_MS or on failure.
async function announce($: any, cwd: string, label: string | undefined): Promise<void> {
  const c = ctx
  if (!c) return
  let sent = false
  const send = (repo?: string) => {
    if (sent || ctx !== c) return
    sent = true
    try {
      emit([c.tracker.start(cwd, label, repo), c.tracker.heartbeat()])
    } catch {
      // reporting must never disturb the session
    }
  }
  try {
    try {
      $.clock.after(REPO_BUDGET_MS, () => send())
    } catch {
      // no timer: the walk alone decides
    }
    const repo = await repoName((p) => $.fs.exists(p), cwd)
    if (sent) {
      // late: the folder fallback went out, the real repo follows as a second session body
      if (ctx === c && repo && repo !== c.tracker.repo) emit([c.tracker.start(cwd, label, repo)])
    } else send(repo)
  } catch {
    send()
  }
}

// The turn start goes out at once with the last known cost; the fresh usage only recalibrates it.
function turnStart(): void {
  if (!ctx) return
  emit([ctx.tracker.turnStart(ctx.tracker.cost)])
}

async function calibrate($: any): Promise<void> {
  const c = ctx
  if (!c) return
  c.tracker.calibrate((await usageOf($)).cost)
}

async function turnEnd($: any, e: any): Promise<void> {
  if (!ctx) return
  if (e.agentId) emit(ctx.tracker.agentEnd(String(e.agentId), String(e.reason ?? '')))
  else emit(ctx.tracker.turnEnd(String(e.reason ?? ''), (await usageOf($)).cost))
}

function stepStarted(e: any): void {
  if (!ctx) return
  emit(ctx.tracker.stepStart(e.agentId ? String(e.agentId) : undefined))
}

async function step($: any, e: any): Promise<void> {
  if (!ctx || e.agentId) return
  const u = await usageOf($)
  emit([ctx.tracker.step(undefined, e.model ? String(e.model) : undefined, u.ctxTokens, u.ctxWindow)])
}

async function spawned($: any, e: any, started: any): Promise<void> {
  if (!ctx || !started || started.deny !== undefined || !started.agentId) return
  emit([ctx.tracker.agentStart(String(started.agentId), String(e.subagentType ?? e.name ?? 'agent'), String(e.description ?? ''), started.model ? String(started.model) : undefined)])
}

async function checked($: any, e: any, verdict: any): Promise<void> {
  if (!ctx) return
  const id = String(e.tool_use_id ?? '')
  emit([ctx.tracker.check(id, String(e.tool ?? ''), verdict?.decision, e.agentId ? String(e.agentId) : undefined)])
  if (ctx.tracker.isCandidate(id) && !graceTimers.has(id)) graceTimers.set(id, $.clock.after(ASK_GRACE_MS, () => graceOver(id)))
}

function judged(e: any, verdict: any): void {
  if (!ctx) return
  emit(ctx.tracker.judged(String(e.tool_use_id ?? ''), verdict?.decision))
}

function toOf(e: any): string | undefined {
  const v = e?.to ?? e?.input?.to
  return typeof v === 'string' ? v : undefined
}

async function callStarted($: any, e: any): Promise<void> {
  if (!ctx) return
  emit(ctx.tracker.callStart(String(e.tool_use_id ?? ''), String(e.tool ?? ''), e.agentId ? String(e.agentId) : undefined, toOf(e)))
}

async function callEnded($: any, e: any, denied: boolean, failed: boolean): Promise<void> {
  if (!ctx) return
  emit(ctx.tracker.callEnd(String(e.tool_use_id ?? ''), denied, failed))
}

async function lookup($: any, agentId: string): Promise<void> {
  if (!ctx || !ctx.tracker.unseen(agentId) || looked.has(agentId)) return
  looked.add(agentId)
  if (looked.size > 500) looked.delete(looked.values().next().value as string)
  const list = await $.agent.list()
  if (ctx) emit(ctx.tracker.firstSight(agentId, list))
}

function received(e: any): void {
  if (!ctx) return
  const k = e?.origin?.kind
  if (k !== 'peer-send-message' && k !== 'peer') return
  emit([ctx.tracker.received(e.agentId ? String(e.agentId) : undefined)])
}

async function ended($: any, e: any): Promise<void> {
  if (!ctx) return
  emit([ctx.tracker.bye(String(e.reason ?? 'other'))])
  await flush($, ctx)
}

export const register: Register = (on, options) => {
  on('session.start', (async ($: any, e: any, next: any) => {
    void guard(() => boot($, e, options))
    return next(e)
  }) as any)
  on('turn.start', (async ($: any, e: any, next: any) => {
    if (e.agentId === undefined) {
      try {
        turnStart()
      } catch {
        // reporting must never disturb the session
      }
      void guard(() => calibrate($))
    } else void guard(() => lookup($, String(e.agentId)))
    return next(e)
  }) as any)
  on('turn.step', (async function* ($: any, e: any, next: any) {
    try {
      stepStarted(e)
    } catch {
      // reporting must never disturb the session
    }
    void guard(() => step($, e))
    return yield* next(e)
  }) as any)
  on('turn.complete', (async ($: any, e: any, next: any) => {
    void guard(() => turnEnd($, e))
    return next(e)
  }) as any)
  on('agent.spawn', (async ($: any, e: any, next: any) => {
    const started = await next(e)
    await guard(() => spawned($, e, started))
    return started
  }) as any)
  // Not WebFetch or WebSearch: a tool.run hook on them turns off their move to the background.
  on('tool.run', { tool: /^(?!WebFetch$|WebSearch$)/ }, (async (_$: any, e: any, next: any) => {
    try {
      ranNow(e)
    } catch {
      // reporting must never disturb the session
    }
    return next(e)
  }) as any)
  on('tool.judge', (async ($: any, e: any, next: any) => {
    const verdict = await next(e)
    try {
      judged(e, verdict)
    } catch {
      // reporting must never disturb the session
    }
    // The classifier could not settle it: a dialog may follow, so the call becomes a candidate with its grace timer.
    if (verdict?.decision === 'ask') await guard(() => checked($, e, verdict))
    return verdict
  }) as any)
  on('tool.call', (async ($: any, e: any, next: any) => {
    if (e.agentId) void guard(() => lookup($, String(e.agentId)))
    await guard(() => callStarted($, e))
    let denied = false
    let failed = false
    try {
      const ran = await next(e)
      denied = ran?.deny !== undefined
      failed = ran?.isError === true
      return ran
    } catch (err) {
      denied = true
      throw err
    } finally {
      await guard(() => callEnded($, e, denied, failed))
    }
  }) as any)
  on('session.receive', (async (_$: any, e: any, next: any) => {
    try {
      received(e)
    } catch {
      // reporting must never disturb the session
    }
    return next(e)
  }) as any)
  on('session.end', (async ($: any, e: any, next: any) => {
    void guard(() => ended($, e))
    return next(e)
  }) as any)
  on('command.run', { command: 'openspace' }, (async ($: any) => ({ text: await commandText($, ctx) })) as any)
}
