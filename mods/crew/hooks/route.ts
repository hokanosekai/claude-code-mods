// Routing between sessions: address translation, access control, wake, anti-loop and protocol check.
// The pure rules come first, each over (sender, target, counts); the `$` shell is onSend further down.
import { durableReq } from './command'
import { EPHEMERAL, SLUG, type Config, type ScopeConf } from './config'
import { ownerOf } from './lifecycle'
import { isExpired, isMine, KEY, type Entry, type Lead, type Owner, type PairRec } from './registry'
import { spawn } from './spawn'
import { cas, SKIP } from './store'

export type Sender = { owner: Owner; scope: string | null; isLead: boolean }
export type Target =
  | { kind: 'live'; scope: string | 'lead'; address: string }
  | { kind: 'stopped'; scope: string }
  | { kind: 'pending'; scope: string }
  | { kind: 'unaddressable'; scope: string } // live but no socket address to deliver to: refused, never passed through
  | { kind: 'foreign' }

const HOUR_MS = 3_600_000
const MINUTE_MS = 60_000
export const TYPES = ['ASK', 'ANSWER', 'INFO', 'DONE', 'BLOCKED', 'HANDOFF', 'VERDICT'] as const

// A crew name: `lead`, a configured scope, or an ephemeral with a registry entry. Anything else is not ours.
export function resolveTarget(to: string, entries: Entry[], lead: Lead | undefined, cfg: Config): Target {
  if (to === 'lead') {
    if (!lead) return { kind: 'foreign' }
    return lead.owner.address ? { kind: 'live', scope: 'lead', address: lead.owner.address } : { kind: 'unaddressable', scope: 'lead' }
  }
  const entry = entries.find((e) => e.scope === to)
  const configured = Object.hasOwn(cfg.scopes, to)
  if (!configured && !(EPHEMERAL.test(to) && entry)) return { kind: 'foreign' }
  if (entry?.state === 'pending') return { kind: 'pending', scope: to }
  if (entry?.state === 'live') return entry.owner?.address ? { kind: 'live', scope: to, address: entry.owner.address } : { kind: 'unaddressable', scope: to }
  return configured ? { kind: 'stopped', scope: to } : { kind: 'foreign' }
}

const globMatch = (pattern: string, name: string): boolean => {
  const i = pattern.indexOf('*')
  if (i < 0) return pattern === name
  const head = pattern.slice(0, i)
  const tail = pattern.slice(i + 1)
  return name.length >= head.length + tail.length && name.startsWith(head) && name.endsWith(tail)
}

// true, or the refusal text. A session crew did not start and that is not the lead is `user-session`: only `*` matches it.
export function mayReach(sender: Sender, target: string, cfg: Config): true | string {
  if (target === 'lead') return true
  const conf: ScopeConf | undefined = Object.hasOwn(cfg.scopes, target) ? cfg.scopes[target] : undefined
  const accept = conf ? conf.acceptFrom : ['lead']
  const names = [...(sender.scope ? [sender.scope] : []), ...(sender.isLead ? ['lead'] : [])]
  if (names.length === 0) names.push('user-session')
  const ok = accept.some((a) => a === '*' || names.some((n) => (n === 'user-session' ? false : globMatch(a, n))))
  return ok ? true : `${target} does not accept messages from ${names[0]} (accept_from: ${accept.join(', ') || 'nobody'}); ask the lead or the person`
}

export function wakeDecision(conf: ScopeConf, wakesInLastMinute: number, cfg: Config): 'wake' | 'ask' | 'rate-limited' {
  if (conf.wake !== 'auto') return 'ask'
  return wakesInLastMinute >= cfg.maxWakesPerMin ? 'rate-limited' : 'wake'
}

export const recent = (stamps: number[], now: number, windowMs: number): number[] => stamps.filter((t) => now - t < windowMs)
export const recentMinute = (stamps: number[], now: number) => recent(stamps, now, MINUTE_MS)

// Sliding hour: a stamp older than an hour no longer counts.
export function pairCheck(stamps: number[], now: number, limit: number): { ok: true; next: number[] } | { ok: false } {
  const kept = recent(stamps, now, HOUR_MS)
  return kept.length >= limit ? { ok: false } : { ok: true, next: [...kept, now] }
}

export function checkHeader(text: string): { ok: true; type: string } | { ok: false; reason: string } {
  const first = text.trimStart().split('\n', 1)[0]
  const m = /^\[crew:([A-Za-z]+)(?: re=\d+)?\]/.exec(first)
  if (!m) return { ok: false, reason: 'first line must be [crew:TYPE] or [crew:TYPE re=N]' }
  if (!(TYPES as readonly string[]).includes(m[1])) return { ok: false, reason: `unknown type ${m[1]}, use ${TYPES.join('|')}` }
  return { ok: true, type: m[1] }
}

// ---- shell ----

const RESEND = (scope: string) => `${scope} is starting, resend in ~20 s`

type SendEvent = { to: string; text: string; origin?: { kind: string } }
type Next = (e: any) => any
export type RouteCtx = { cfg: Config | null; now: number; cfgError?: string }
const refuse = (reason: string) => ({ isDelivered: false as const, reason })
const msgOf = (e: unknown) => (e instanceof Error ? e.message : String(e))

// No ps: the identity cached at session start, the lead key and the live entries read one by one.
async function senderOf($: any): Promise<Sender> {
  const owner = await ownerOf($)
  const leadRaw = await $.store.get(KEY.lead)
  const isLead = leadRaw && typeof leadRaw === 'object' && leadRaw.owner ? isMine(leadRaw, owner) : false
  let scope: string | null = null
  const keys: string[] = (await $.store.keys()).filter((k: string) => k.startsWith(KEY.prefix))
  for (const k of keys) {
    const e = (await $.store.get(k)) as Entry | undefined
    if (e && e.state === 'live' && isMine(e, owner)) {
      scope = e.scope
      break
    }
  }
  return { owner, scope, isLead }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// When routing fails, only a target provably foreign may pass: anything that could be a crew name, a socket or a session id is refused.
const looksCrew = (to: string): boolean => {
  const t = to.trim().toLowerCase()
  return t === 'lead' || SLUG.test(t) || EPHEMERAL.test(t) || t.startsWith('uds:') || UUID.test(t)
}

// Scheme case-insensitive, path normalized, no trailing slash: two spellings of one socket compare equal.
export function normAddr(a: string): string {
  const t = a.trim()
  const m = /^([A-Za-z][A-Za-z0-9+.-]*):(.*)$/.exec(t)
  if (!m) return t
  const out: string[] = []
  for (const seg of m[2].split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') out.pop()
    else out.push(seg)
  }
  return `${m[1].toLowerCase()}:${m[2].startsWith('/') ? '/' : ''}${out.join('/')}`
}

// The crew name a `to` stands for, whatever its spelling: the bare name (any case, trimmed), or the address or
// session id of a live entry or of the lead. Entries come first: a session that is both the lead and a scope is the
// scope, so the scope's accept_from applies. null: not a crew name. No ps, direct key reads.
// With no config only the registry is known: every registry name counts.
async function canonical($: any, to: string, cfg: Config | null): Promise<string | null> {
  const t = to.trim()
  const lower = t.toLowerCase()
  if (lower === 'lead') return 'lead'
  if (cfg && Object.hasOwn(cfg.scopes, lower)) return lower
  const keys: string[] = (await $.store.keys()).filter((k: string) => k.startsWith(KEY.prefix))
  const entries: Entry[] = []
  for (const k of keys) {
    const e = await $.store.get(k)
    if (e && typeof e === 'object') entries.push(e as Entry)
  }
  if (entries.some((e) => e.scope === lower) && (EPHEMERAL.test(lower) || !cfg)) return lower
  const known = (n: string) => !cfg || Object.hasOwn(cfg.scopes, n) || EPHEMERAL.test(n)
  const leadRaw = (await $.store.get(KEY.lead)) as Lead | undefined
  const leadOwner = leadRaw && typeof leadRaw === 'object' ? leadRaw.owner : undefined
  const find = (addr: string): string | null => {
    const same = (o?: Owner) => !!o && !!o.address && normAddr(o.address) === addr
    const hit = entries.find((e) => same(e.owner) && known(e.scope))
    return hit ? hit.scope : same(leadOwner) ? 'lead' : null
  }
  // Entries in any state come first, by address or session id; the caller then applies that scope's own rules.
  const byId = entries.find((e) => e.owner?.sessionId === t && known(e.scope))
  if (byId) return byId.scope
  if (leadOwner?.sessionId === t) return 'lead'
  const lexical = find(normAddr(t))
  if (lexical !== null || !/^uds:/i.test(t)) return lexical
  // One stat, only for a socket path not matched as spelled: a symlink to a crew socket is that session.
  try {
    const real = (await $.fs.stat(t.slice(4), { resolve: true })).realPath
    return typeof real === 'string' && real !== '' ? find(normAddr(`uds:${real}`)) : null
  } catch {
    return null
  }
}

async function targetOf($: any, name: string, cfg: Config, now: number): Promise<Target> {
  const lead = name === 'lead' ? ((await $.store.get(KEY.lead)) as Lead | undefined) : undefined
  let entries: Entry[] = []
  if (Object.hasOwn(cfg.scopes, name) || EPHEMERAL.test(name)) {
    const e = (await $.store.get(KEY.entry(name))) as Entry | undefined
    if (e && typeof e === 'object' && !isExpired(e, now)) entries = [e]
  }
  return resolveTarget(name, entries, lead && typeof lead === 'object' && lead.owner ? lead : undefined, cfg)
}

async function wake($: any, cfg: Config, scope: string, sender: Sender, now: number): Promise<string> {
  const conf = cfg.scopes[scope]
  if (conf.wake !== 'auto') return `ask the person to start ${scope} (/crew up ${scope})`
  let decision: ReturnType<typeof wakeDecision> = 'wake'
  const r = await cas<number[]>($, KEY.wakes, (cur) => {
    const kept = recentMinute(Array.isArray(cur) ? cur : [], now)
    decision = wakeDecision(conf, kept.length, cfg)
    return decision === 'wake' ? [...kept, now] : SKIP
  })
  if (!r.ok) return `crew: could not count the wake of ${scope} (${r.reason}), retry`
  if (decision === 'rate-limited') return `${scope} is stopped and ${cfg.maxWakesPerMin} wakes per minute are already used, retry later`
  const by = sender.scope ?? 'user'
  const spawner = sender.scope ? { pid: sender.owner.pid, procStart: sender.owner.procStart } : undefined
  const out = await spawn($, cfg, durableReq(cfg, scope, undefined, by, spawner, 'wake'), { dryRun: false, now })
  if (!out.ok) return out.message === `${scope} is starting` || out.message === `${scope} is already running` ? RESEND(scope) : out.message
  return RESEND(scope)
}

async function countPair($: any, cfg: Config, from: string, to: string, now: number): Promise<{ ok: boolean; notify: boolean; error?: string }> {
  let over = false
  let notify = false
  const r = await cas<PairRec>($, KEY.pair(from, to), (cur) => {
    over = false
    notify = false
    const stamps = Array.isArray(cur?.stamps) ? cur!.stamps : []
    const c = pairCheck(stamps, now, cfg.pairLimit)
    if (c.ok) return { stamps: c.next }
    over = true
    if (cur?.notified) return SKIP
    notify = true
    return { stamps: recent(stamps, now, 3_600_000), notified: true }
  })
  if (!r.ok) {
    await $.ui.log(`crew: pair ${from}->${to} not counted (${r.reason})`)
    return { ok: false, notify: false, error: `crew could not count ${from} -> ${to} (${r.reason}), resend in a moment` }
  }
  return { ok: !over, notify }
}

async function tellLead($: any, cfg: Config, sender: Sender, from: string, to: string): Promise<void> {
  try {
    const lead = (await $.store.get(KEY.lead)) as Lead | undefined
    const address = lead?.owner?.address
    if (!address || isMine(lead!, sender.owner)) return
    await $.session.send({ to: address, text: `[crew:INFO]\npair ${from} -> ${to} paused: more than ${cfg.pairLimit} messages in an hour. Look at what they are doing.` })
  } catch (e) {
    await $.ui.log(`crew: could not tell the lead about ${from} -> ${to} (${msgOf(e)})`)
  }
}

type Plan = { kind: 'pass' } | { kind: 'refuse'; reason: string } | { kind: 'send'; to: string }

async function decide($: any, e: SendEvent, cfg: Config | null, now: number, cfgError?: string): Promise<Plan> {
  const name = await canonical($, String(e.to), cfg)
  if (name === null) return { kind: 'pass' }
  if (cfg === null) return { kind: 'refuse', reason: `crew config invalid: ${cfgError ?? 'run /crew doctor'}` }
  const target = await targetOf($, name, cfg, now)
  if (target.kind === 'foreign') return { kind: 'pass' }
  const sender = await senderOf($)
  const dest = target.scope
  const reach = mayReach(sender, dest, cfg)
  if (reach !== true) return { kind: 'refuse', reason: reach }
  const from = sender.scope ?? (sender.isLead ? 'lead' : `pid${sender.owner.pid}`)
  if (cfg.protocolCheck !== 'off') {
    const h = checkHeader(String(e.text))
    if (!h.ok) {
      if (cfg.protocolCheck === 'strict') return { kind: 'refuse', reason: `message refused by crew protocol: ${h.reason}` }
      await $.ui.log(`crew: message ${from} -> ${dest} without a protocol header (${h.reason})`)
    }
  }
  if (target.kind === 'unaddressable') return { kind: 'refuse', reason: `${dest} is live but not addressable` }
  if (target.kind === 'pending') return { kind: 'refuse', reason: RESEND(dest) }
  if (target.kind === 'stopped') return { kind: 'refuse', reason: await wake($, cfg, dest, sender, now) }
  const pair = await countPair($, cfg, from, dest, now)
  if (!pair.ok) {
    if (pair.notify) await tellLead($, cfg, sender, from, dest)
    return { kind: 'refuse', reason: pair.error ?? `${from} -> ${dest} is paused: more than ${cfg.pairLimit} messages in the last hour` }
  }
  return { kind: 'send', to: target.address }
}

// Never throws. An error once the target is a crew name or address refuses the send; only a foreign target fails open.
export async function onSend($: any, e: SendEvent, next: Next, ctx: RouteCtx): Promise<unknown> {
  const cfg = ctx.cfg
  if (e.origin?.kind !== 'model') return next(e)
  let plan: Plan
  try {
    plan = await decide($, e, cfg, ctx.now, ctx.cfgError)
  } catch (err) {
    try {
      await $.ui.log(`crew: send routing failed (${msgOf(err)})`)
    } catch {
      // nothing more to do
    }
    plan = looksCrew(String(e.to)) ? { kind: 'refuse', reason: `crew could not check this message (${msgOf(err)}), resend` } : { kind: 'pass' }
  }
  if (plan.kind === 'pass') return next(e)
  if (plan.kind === 'refuse') return refuse(plan.reason)
  return next({ ...e, to: plan.to })
}
