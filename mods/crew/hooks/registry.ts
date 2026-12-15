export type Owner = { pid: number; procStart: string; sessionId: string; address: string }
export type Entry = {
  scope: string
  kind: 'durable' | 'ephemeral'
  state: 'pending' | 'live'
  owner?: Owner
  spawnedBy: string
  spawner?: { pid: number; procStart: string } // the spawning session's process, absent for the user
  cwd: string
  group: string
  backend: string
  handle?: string
  brief: string
  nonce?: string // proves the launched session is the one crew started; cleared at claim
  trustWait: boolean
  pendingSince: number
  startedAt?: number
  closeRequestedAt?: number
}
export type Lead = { owner: Owner; since: number }

export const KEY = {
  entry: (s: string) => `crew/s/${s}`,
  lead: 'crew/lead',
  prefix: 'crew/s/',
  pair: (from: string, to: string) => `crew/pair/${from}:${to}`,
  pairPrefix: 'crew/pair/',
  wakes: 'crew/wakes',
}
export type PairRec = { stamps: number[]; notified?: boolean }
const HOUR_MS = 3_600_000

// When a pair over its limit may talk again (ms epoch), or null when it is not paused.
export function pausedUntil(rec: unknown, now: number, limit: number): number | null {
  const stamps = Array.isArray((rec as PairRec | undefined)?.stamps) ? (rec as PairRec).stamps.filter((t) => typeof t === 'number' && now - t < HOUR_MS) : []
  if (stamps.length < limit) return null
  return [...stamps].sort((a, b) => a - b)[stamps.length - limit] + HOUR_MS
}
export const PENDING_TTL_MS = 90_000
export const TRUST_TTL_MS = 600_000

export type ReserveReq = Omit<Entry, 'state' | 'owner' | 'pendingSince' | 'startedAt' | 'closeRequestedAt'>

export function isExpired(e: Entry, now: number): boolean {
  return e.state === 'pending' && now - e.pendingSince > (e.trustWait ? TRUST_TTL_MS : PENDING_TTL_MS)
}

export function reserve(
  current: Entry | undefined,
  req: ReserveReq,
  now: number,
): { ok: true; entry: Entry } | { ok: false; reason: 'live' | 'starting' } {
  if (current && current.state === 'live') return { ok: false, reason: 'live' }
  if (current && !isExpired(current, now)) return { ok: false, reason: 'starting' }
  return { ok: true, entry: { ...req, state: 'pending', pendingSince: now } }
}

export function claim(
  e: Entry | undefined,
  me: Owner,
  interactive: boolean,
  now: number,
): { ok: true; entry: Entry } | { ok: false; reason: 'not-interactive' | 'no-pending' | 'taken' | 'already-mine' } {
  if (!interactive) return { ok: false, reason: 'not-interactive' }
  if (!e || e.state !== 'pending' || isExpired(e, now)) {
    if (e && e.state === 'live') return { ok: false, reason: isMine(e, me) ? 'already-mine' : 'taken' }
    return { ok: false, reason: 'no-pending' }
  }
  return { ok: true, entry: { ...e, state: 'live', owner: { ...me }, startedAt: now } }
}

export function isMine(e: { owner?: Owner }, me: Owner): boolean {
  return !!e.owner && e.owner.pid === me.pid && e.owner.procStart === me.procStart
}

export function refresh(e: Entry, me: Owner): Entry {
  if (!e.owner || !isMine(e, me)) return e
  return { ...e, owner: { ...e.owner, sessionId: me.sessionId, address: me.address } }
}

// Expired pending entries are purged by the store layer before counting.
export function countActive(entries: Entry[]): number {
  return entries.filter((e) => e.state === 'pending' || e.state === 'live').length
}

export function liveness(o: Owner, procStartOf: (pid: number) => string | null): 'alive' | 'dead' {
  const s = procStartOf(o.pid)
  if (s === null) return 'dead'
  if (o.procStart === '') return 'alive'
  return s === o.procStart ? 'alive' : 'dead'
}
