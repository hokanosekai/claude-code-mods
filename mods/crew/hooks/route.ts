// Routing between sessions: address translation, access control, wake, anti-loop and protocol check.
// The pure rules come first, each over (sender, target, counts); the `$` shell is onSend further down.
import { EPHEMERAL, type Config, type ScopeConf } from './config'
import type { Entry, Lead, Owner } from './registry'

export type Sender = { owner: Owner; scope: string | null; isLead: boolean }
export type Target =
  | { kind: 'live'; scope: string | 'lead'; address: string }
  | { kind: 'stopped'; scope: string }
  | { kind: 'pending'; scope: string }
  | { kind: 'foreign' }

const HOUR_MS = 3_600_000
const MINUTE_MS = 60_000
export const TYPES = ['ASK', 'ANSWER', 'INFO', 'DONE', 'BLOCKED', 'HANDOFF', 'VERDICT'] as const

// A crew name: `lead`, a configured scope, or an ephemeral with a registry entry. Anything else is not ours.
export function resolveTarget(to: string, entries: Entry[], lead: Lead | undefined, cfg: Config): Target {
  if (to === 'lead') return lead?.owner.address ? { kind: 'live', scope: 'lead', address: lead.owner.address } : { kind: 'foreign' }
  const entry = entries.find((e) => e.scope === to)
  const configured = Object.hasOwn(cfg.scopes, to)
  if (!configured && !(EPHEMERAL.test(to) && entry)) return { kind: 'foreign' }
  if (entry?.state === 'pending') return { kind: 'pending', scope: to }
  if (entry?.state === 'live') return entry.owner?.address ? { kind: 'live', scope: to, address: entry.owner.address } : { kind: 'foreign' }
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
