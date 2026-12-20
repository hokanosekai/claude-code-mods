// Wire format between the mod and the daemon, and the views the daemon sends to the page.
export const MAX_STR = 120
export const TASK_MAX = 80
export const REPO_MAX = 60
export const SEATS = 16
export const ISLANDS = 4
export const ISLAND_SIZE = SEATS / ISLANDS
export const islandOf = (seat: number): number => Math.floor(seat / ISLAND_SIZE)

export type AgentSnap = { agentId: string; type: string; desc: string; tool?: string; task?: string }
export type Base = { pid: number; sid: string; epoch: number; seq: number }
export type Body =
  | { kind: 'session'; cwdName: string; repo?: string; model?: string; label?: string }
  | { kind: 'turn'; phase: 'start' }
  | { kind: 'turn'; phase: 'end'; reason?: string; costAdded?: number; cost?: number }
  | { kind: 'step'; agentId?: string; ctxTokens?: number; ctxWindow?: number; model?: string }
  | { kind: 'agent'; phase: 'start'; agentId: string; type: string; desc: string; model?: string }
  | { kind: 'agent'; phase: 'end'; agentId: string; reason?: string }
  | { kind: 'agent'; phase: 'task'; agentId: string; text: string }
  | { kind: 'perm'; phase: 'ask'; id: string; tool: string }
  | { kind: 'perm'; phase: 'settled'; id: string; denied: boolean }
  | { kind: 'tool'; phase: 'start' | 'end'; id: string; tool: string; agentId?: string; to?: string; ok?: false } // ok is sent only when the call failed or was refused
  | { kind: 'msg'; phase: 'in'; agentId?: string }
  | { kind: 'bye'; reason: string }
  | { kind: 'hb'; agents: AgentSnap[]; turnActive: boolean; pendingPerms: string[]; ctxTokens: number; ctxWindow: number; cost: number; cwdName: string; repo?: string; model: string; label?: string; limits?: Limit[] }
export type WireEvent = Base & Body

export type LimitKind = 'five_hour' | 'seven_day'
export type Limit = { kind: LimitKind; pct: number; resetsAt?: number } // pct 0..100, resetsAt in ms epoch
export type Weather = Limit // the most used window across the live sessions
export const MAX_SESSIONS = 256 // the daemon keeps at most this many live sessions
export type FloorInfo = { n: number; repo: string | null; count: number } // floor 0 is shared (repo null)

export type Status = 'working' | 'waiting_perm' | 'idle' | 'stale'
export type AgentView = { id: string; type: string; desc: string; tool?: string; task?: string; startedAt: number }
export type RecentEvent = { at: number; text: string }
export type SessionView = {
  pid: number; sid: string; displayName: string; cwdName: string; repo: string; model: string; status: Status; seat: number | null
  floor: number // 0 is the shared floor, 1..N the repo floors; seat is per floor
  agents: AgentView[]; tool?: string; ctxTokens: number; ctxWindow: number; cost: number; arrivedAt: number
  idleSince: number | null // ms epoch of the last turn end (or arrival) while the session is idle, null otherwise
  lastToolFailedAt: number | null // ms epoch of the last failed or refused main-thread tool call of the running turn, null otherwise: a flag, never an error text
  recent: RecentEvent[]
}
export type Flight = { from: number; to: number | null; at: number }
export type Patch =
  | { kind: 'session'; session: SessionView }
  | { kind: 'removed'; pid: number }
  | { kind: 'flight'; flight: Flight }
  | { kind: 'meta'; floors: FloorInfo[]; weather: Weather | null }

const str = (v: unknown, max = MAX_STR): string | undefined => (typeof v === 'string' ? Array.from(v).slice(0, max).join('') : undefined)
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const nonNeg = (v: unknown): number | undefined => { const n = num(v); return n !== undefined && n >= 0 ? n : undefined }
const uint = (v: unknown): number | undefined => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : undefined)
const opt = (k: string, v: unknown): Record<string, unknown> => (v === undefined ? {} : { [k]: v })

function agentsOf(v: unknown): AgentSnap[] {
  if (!Array.isArray(v)) return []
  return v.slice(0, 50).flatMap((a) => {
    if (!a || typeof a !== 'object') return []
    const r = a as Record<string, unknown>
    const agentId = str(r.agentId)
    if (!agentId) return []
    return [{ agentId, type: str(r.type) ?? 'agent', desc: str(r.desc) ?? '', ...opt('tool', str(r.tool)), ...opt('task', str(r.task, TASK_MAX)) } as AgentSnap]
  })
}

const LIMIT_KINDS: readonly LimitKind[] = ['five_hour', 'seven_day']
const isLimitKind = (k: unknown): k is LimitKind => LIMIT_KINDS.some((l) => l === k)

// The two plan windows, one each (the first valid window of a kind wins), pct clamped to 0..100, resetsAt only as a non-negative safe integer; anything else is dropped.
export function limitsOf(v: unknown): Limit[] {
  if (!Array.isArray(v)) return []
  const out: Limit[] = []
  for (const x of v.slice(0, 50)) {
    if (out.length >= LIMIT_KINDS.length) break
    if (!x || typeof x !== 'object') continue
    const r = x as Record<string, unknown>
    const pct = num(r.pct)
    const kind = r.kind
    if (!isLimitKind(kind) || pct === undefined || out.some((l) => l.kind === kind)) continue
    const resetsAt = uint(r.resetsAt)
    out.push(resetsAt === undefined ? { kind, pct: Math.min(100, Math.max(0, pct)) } : { kind, pct: Math.min(100, Math.max(0, pct)), resetsAt })
  }
  return out
}

function bodyOf(o: Record<string, unknown>): Record<string, unknown> | null {
  switch (o.kind) {
    case 'session': {
      const cwdName = str(o.cwdName)
      return cwdName === undefined ? null : { kind: 'session', cwdName, ...opt('repo', str(o.repo, REPO_MAX)), ...opt('model', str(o.model)), ...opt('label', str(o.label)) }
    }
    case 'turn':
      if (o.phase === 'start') return { kind: 'turn', phase: 'start' }
      if (o.phase === 'end') return { kind: 'turn', phase: 'end', ...opt('reason', str(o.reason)), ...opt('costAdded', nonNeg(o.costAdded)), ...opt('cost', nonNeg(o.cost)) }
      return null
    case 'step':
      return { kind: 'step', ...opt('agentId', str(o.agentId)), ...opt('ctxTokens', nonNeg(o.ctxTokens)), ...opt('ctxWindow', nonNeg(o.ctxWindow)), ...opt('model', str(o.model)) }
    case 'agent': {
      const agentId = str(o.agentId)
      if (!agentId) return null
      if (o.phase === 'start') return { kind: 'agent', phase: 'start', agentId, type: str(o.type) ?? 'agent', desc: str(o.desc) ?? '', ...opt('model', str(o.model)) }
      if (o.phase === 'end') return { kind: 'agent', phase: 'end', agentId, ...opt('reason', str(o.reason)) }
      if (o.phase === 'task') {
        const text = str(o.text, TASK_MAX)
        return text === undefined ? null : { kind: 'agent', phase: 'task', agentId, text }
      }
      return null
    }
    case 'perm': {
      const id = str(o.id)
      if (!id) return null
      if (o.phase === 'ask') return { kind: 'perm', phase: 'ask', id, tool: str(o.tool) ?? '?' }
      if (o.phase === 'settled') return { kind: 'perm', phase: 'settled', id, denied: o.denied === true }
      return null
    }
    case 'tool': {
      const id = str(o.id)
      const tool = str(o.tool)
      if (!id || !tool || (o.phase !== 'start' && o.phase !== 'end')) return null
      return { kind: 'tool', phase: o.phase, id, tool, ...opt('agentId', str(o.agentId)), ...opt('to', tool === 'SendMessage' ? str(o.to) : undefined), ...opt('ok', o.phase === 'end' && o.ok === false ? false : undefined) }
    }
    case 'msg':
      return o.phase === 'in' ? { kind: 'msg', phase: 'in', ...opt('agentId', str(o.agentId)) } : null
    case 'bye':
      return { kind: 'bye', reason: str(o.reason) ?? 'other' }
    case 'hb': {
      const pendingPerms = Array.isArray(o.pendingPerms) ? o.pendingPerms.slice(0, 50).flatMap((p) => { const s = str(p); return s ? [s] : [] }) : []
      const limits = limitsOf(o.limits)
      return {
        kind: 'hb', agents: agentsOf(o.agents), turnActive: o.turnActive === true, pendingPerms,
        ctxTokens: nonNeg(o.ctxTokens) ?? 0, ctxWindow: nonNeg(o.ctxWindow) ?? 0, cost: nonNeg(o.cost) ?? 0,
        cwdName: str(o.cwdName) ?? '', ...opt('repo', str(o.repo, REPO_MAX)), model: str(o.model) ?? '', ...opt('label', str(o.label)),
        ...opt('limits', limits.length > 0 ? limits : undefined),
      }
    }
    default:
      return null
  }
}

// Validates and trims one untrusted wire event; null when it is not one.
export function parseEvent(x: unknown): WireEvent | null {
  if (!x || typeof x !== 'object') return null
  const o = x as Record<string, unknown>
  const pid = uint(o.pid)
  const epoch = uint(o.epoch)
  const seq = uint(o.seq)
  const sid = str(o.sid, 64)
  if (pid === undefined || pid <= 0 || pid > 4194304 || epoch === undefined || seq === undefined || sid === undefined) return null
  const body = bodyOf(o)
  return body ? ({ pid, sid, epoch, seq, ...body } as WireEvent) : null
}
