// The daemon's state and the deterministic fold of wire events into it (no I/O, the clock is an argument).
import { ISLAND_SIZE, ISLANDS, MAX_SESSIONS, SEATS, islandOf, type AgentView, type Flight, type Limit, type Patch, type RecentEvent, type SessionView, type Status, type WireEvent } from '../shared/wire'
import { floorFor, floorsOf } from './floors'

export type Session = {
  pid: number; sid: string; epoch: number; lastSeq: number
  label: string; cwdName: string; repo: string; displayName: string; named: boolean
  model: string; seat: number | null; floor: number; placed: boolean; arrivedAt: number; idleSince: number; failedAt: number | null
  agents: Map<string, AgentView>; tools: Map<string, string>; tool?: string
  ctxTokens: number; ctxWindow: number; cost: number
  pendingPerms: Set<string>; turnActive: boolean
  stale: boolean; staleSince: number | null; lastSeen: number
  recent: RecentEvent[]
  limits: Limit[]
  limitsAt: number
}
export type Outbound = { from: number; to: string; at: number }
export type State = { sessions: Map<number, Session>; outbound: Outbound[]; floorBorn: Map<string, number> }
export type Effects = { changed: Set<number>; removed: number[]; flights: Flight[] }

const RECENT = 20
const CAP = 50
export { MAX_SESSIONS }
export const PAIR_MS = 5000

export const emptyState = (): State => ({ sessions: new Map(), outbound: [], floorBorn: new Map() })
export const noEffects = (): Effects => ({ changed: new Set(), removed: [], flights: [] })

export function statusOf(s: Session): Status {
  if (s.stale) return 'stale'
  if (s.pendingPerms.size > 0) return 'waiting_perm'
  if (s.turnActive) return 'working'
  return 'idle'
}

export function view(s: Session): SessionView {
  const status = statusOf(s)
  return {
    pid: s.pid, sid: s.sid, displayName: s.displayName, cwdName: s.cwdName, repo: s.repo, model: s.model, status, seat: s.seat, floor: s.floor,
    agents: [...s.agents.values()].map((a) => ({ ...a })), ...(s.tool ? { tool: s.tool } : {}),
    ctxTokens: s.ctxTokens, ctxWindow: s.ctxWindow, cost: s.cost, arrivedAt: s.arrivedAt,
    idleSince: status === 'idle' ? s.idleSince : null, lastToolFailedAt: s.failedAt, recent: [...s.recent],
  }
}

const busy = (s: Session): boolean => s.turnActive || s.pendingPerms.size > 0

// A new session sits in an island already used by its repo on its floor, else in an empty island, else on any free seat of the floor; null when the floor is full.
export function seatFor(state: State, floor: number, repo: string): number | null {
  const seated = [...state.sessions.values()].filter((s) => s.seat !== null && s.floor === floor)
  const used = new Set(seated.map((s) => s.seat as number))
  const freeIn = (island: number): number | null => {
    for (let i = island * ISLAND_SIZE; i < (island + 1) * ISLAND_SIZE; i++) if (!used.has(i)) return i
    return null
  }
  if (repo) {
    for (let k = 0; k < ISLANDS; k++) {
      if (!seated.some((s) => islandOf(s.seat as number) === k && s.repo === repo)) continue
      const seat = freeIn(k)
      if (seat !== null) return seat
    }
  }
  for (let k = 0; k < ISLANDS; k++) if (!seated.some((s) => islandOf(s.seat as number) === k)) return k * ISLAND_SIZE
  for (let i = 0; i < SEATS; i++) if (!used.has(i)) return i
  return null
}

function nameFor(state: State, base: string, self: number): string {
  const taken = new Set([...state.sessions.values()].filter((s) => s.pid !== self).map((s) => s.displayName))
  if (!taken.has(base)) return base
  for (let n = 2; ; n++) if (!taken.has(`${base} #${n}`)) return `${base} #${n}`
}

function create(state: State, pid: number, now: number): Session {
  const s: Session = {
    pid, sid: '', epoch: Number.NaN, lastSeq: -1, label: '', cwdName: '', repo: '', displayName: '', named: false,
    model: '', seat: null, floor: 0, placed: false, arrivedAt: now, idleSince: now, failedAt: null, agents: new Map(), tools: new Map(), ctxTokens: 0, ctxWindow: 0, cost: 0,
    pendingPerms: new Set(), turnActive: false, stale: false, staleSince: null, lastSeen: now, recent: [], limits: [], limitsAt: 0,
  }
  s.displayName = nameFor(state, `pid ${pid}`, pid)
  state.sessions.set(pid, s)
  return s
}

// The display name is set once, from the first label or folder seen, and never recomputed. The repo is the mod's, else the folder.
function identify(state: State, s: Session, cwdName: string, label: string | undefined, repo?: string): void {
  if (cwdName) s.cwdName = cwdName
  if (label !== undefined) s.label = label
  if (repo) s.repo = repo
  else if (!s.repo && cwdName) s.repo = cwdName
  if (!s.named && (s.label || s.cwdName)) {
    s.displayName = nameFor(state, s.label || s.cwdName, s.pid)
    s.named = true
  }
}

function note(s: Session, now: number, text: string): void {
  s.recent.unshift({ at: now, text })
  if (s.recent.length > RECENT) s.recent.length = RECENT
}

// The shown tool is the most recently started main-session call still running.
function syncTool(s: Session): void {
  let last: string | undefined
  for (const name of s.tools.values()) last = name
  s.tool = last
}

function clearTools(s: Session): void {
  s.tools.clear()
  s.tool = undefined
}

function reseat(state: State, fx: Effects): void {
  const waiting = [...state.sessions.values()].filter((s) => s.placed && s.seat === null).sort((a, b) => a.arrivedAt - b.arrivedAt)
  for (const s of waiting) {
    const seat = seatFor(state, s.floor, s.repo)
    if (seat === null) continue
    s.seat = seat
    fx.changed.add(s.pid)
  }
}

// The floors follow the live session count at every change. A session that changes floor drops its seat and takes one on the new floor.
export function relayout(state: State, fx: Effects): void {
  const floors = floorsOf(state.sessions.values(), state.floorBorn)
  for (const s of state.sessions.values()) {
    const n = floorFor(floors, s)
    if (n === s.floor) continue
    s.floor = n
    s.seat = null
    fx.changed.add(s.pid)
  }
  reseat(state, fx)
}

export function remove(state: State, pid: number, fx: Effects): void {
  if (!state.sessions.delete(pid)) return
  state.outbound = state.outbound.filter((o) => o.from !== pid)
  fx.removed.push(pid)
  fx.changed.delete(pid)
  relayout(state, fx)
}

export function resolveTo(state: State, from: number, to: string): number | null {
  const t = to.trim().toLowerCase()
  const others = [...state.sessions.values()].filter((s) => s.pid !== from)
  for (const key of ['displayName', 'label', 'cwdName'] as const) {
    const hit = others.find((s) => s[key] !== '' && s[key].toLowerCase() === t)
    if (hit) return hit.pid
  }
  return null
}

export function reduce(state: State, e: WireEvent, now: number, fx: Effects = noEffects()): Effects {
  let s = state.sessions.get(e.pid)
  if (!s) {
    if (e.kind === 'bye' || state.sessions.size >= MAX_SESSIONS) return fx
    s = create(state, e.pid, now)
  }
  if (e.epoch < s.epoch) return fx
  if (e.epoch !== s.epoch) {
    s.epoch = e.epoch
    s.lastSeq = -1
  }
  if (e.seq <= s.lastSeq) return fx
  s.lastSeq = e.seq
  s.sid = e.sid
  s.lastSeen = now
  const wasStale = s.stale
  s.stale = false
  s.staleSince = null
  fx.changed.add(s.pid)
  const wasBusy = busy(s)
  switch (e.kind) {
    case 'session':
      identify(state, s, e.cwdName, e.label, e.repo)
      if (e.model) s.model = e.model
      break
    case 'turn':
      if (e.phase === 'start') {
        s.turnActive = true
        s.failedAt = null
        note(s, now, 'turn started')
      } else {
        s.turnActive = false
        s.failedAt = null
        clearTools(s)
        if (e.cost !== undefined) s.cost = e.cost
        else if (e.costAdded) s.cost += e.costAdded
        note(s, now, e.costAdded ? `turn done · +$${e.costAdded.toFixed(2)}` : 'turn done')
      }
      break
    case 'step':
      if (!e.agentId) {
        if (e.ctxTokens !== undefined) s.ctxTokens = e.ctxTokens
        if (e.ctxWindow) s.ctxWindow = e.ctxWindow
        if (e.model) s.model = e.model
      }
      break
    case 'agent':
      if (e.phase === 'start') {
        if (s.agents.size < CAP || s.agents.has(e.agentId)) s.agents.set(e.agentId, { id: e.agentId, type: e.type, desc: e.desc, startedAt: now })
        note(s, now, `subagent ${e.type} started`)
      } else if (e.phase === 'task') {
        const a = s.agents.get(e.agentId)
        if (a) a.task = e.text
      } else {
        const a = s.agents.get(e.agentId)
        s.agents.delete(e.agentId)
        if (a) note(s, now, `subagent ${a.type} done`)
      }
      break
    case 'perm':
      if (e.phase === 'ask') {
        if (s.pendingPerms.size < CAP) s.pendingPerms.add(e.id)
        note(s, now, `permission asked · ${e.tool}`)
      } else s.pendingPerms.delete(e.id)
      break
    case 'tool': {
      const a = e.agentId ? s.agents.get(e.agentId) : undefined
      if (e.phase === 'start') {
        if (a) a.tool = e.tool
        else if (!e.agentId) {
          s.tools.delete(e.id)
          if (s.tools.size < CAP) s.tools.set(e.id, e.tool)
          syncTool(s)
        }
        note(s, now, a ? `${e.tool} · ${a.type}` : e.tool)
        // The target is a session name the page cannot match: the receiving session pairs it (msg in), or the sweep gives up (door or name match).
        if (e.tool === 'SendMessage' && e.to) {
          state.outbound.push({ from: s.pid, to: e.to, at: now })
          if (state.outbound.length > CAP) state.outbound.splice(0, state.outbound.length - CAP)
        }
      } else if (a) {
        if (a.tool === e.tool) a.tool = undefined
      } else if (!e.agentId) {
        s.tools.delete(e.id)
        syncTool(s)
        if (e.ok === false) s.failedAt = now
      }
      break
    }
    case 'msg': {
      for (let i = state.outbound.length - 1; i >= 0; i--) {
        const o = state.outbound[i]
        if (o.from === s.pid || now - o.at > PAIR_MS) continue
        state.outbound.splice(i, 1)
        fx.flights.push({ from: o.from, to: s.pid, at: now })
        break
      }
      break
    }
    case 'bye':
      if (e.reason === 'clear') {
        s.agents.clear()
        s.pendingPerms.clear()
        s.turnActive = false
        s.failedAt = null
        clearTools(s)
        note(s, now, '/clear')
      } else remove(state, s.pid, fx)
      break
    case 'hb': {
      identify(state, s, e.cwdName, e.label, e.repo)
      if (e.model) s.model = e.model
      s.turnActive = e.turnActive
      if (!e.turnActive) clearTools(s)
      s.pendingPerms = new Set(e.pendingPerms.slice(0, CAP))
      s.ctxTokens = e.ctxTokens
      if (e.ctxWindow) s.ctxWindow = e.ctxWindow
      s.cost = e.cost
      if (e.limits) {
        s.limits = e.limits
        s.limitsAt = now
      }
      const prev = s.agents
      s.agents = new Map(e.agents.slice(0, CAP).map((a) => {
        const task = a.task ?? prev.get(a.agentId)?.task
        return [a.agentId, { id: a.agentId, type: a.type, desc: a.desc, ...(a.tool ? { tool: a.tool } : {}), ...(task ? { task } : {}), startedAt: prev.get(a.agentId)?.startedAt ?? now }] as [string, AgentView]
      }))
      break
    }
  }
  if (!s.placed && s.repo !== '') s.placed = true
  relayout(state, fx)
  if ((wasBusy || wasStale) && !busy(s)) s.idleSince = now
  return fx
}

export function patches(state: State, fx: Effects): Patch[] {
  const out: Patch[] = fx.removed.map((pid) => ({ kind: 'removed', pid }))
  for (const pid of fx.changed) {
    const s = state.sessions.get(pid)
    if (s) out.push({ kind: 'session', session: view(s) })
  }
  for (const flight of fx.flights) out.push({ kind: 'flight', flight })
  return out
}
