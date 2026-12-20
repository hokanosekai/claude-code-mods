// What the mod knows about its session, and the wire bodies each engine fact turns into. No engine calls here.
import type { AgentSnap, Body, Limit } from '../shared/wire'
import { lastSegment, redact } from './redact'

const ENDED_MAX = 200
const TASK_MAX = 80

// The part of $.agent.list() rows the tracker reads.
export type ListedAgent = { id: string; type?: string; name?: string; description?: string; label?: string; status?: string }
const ACTIVE = new Set(['pending', 'running', 'waiting'])

function startOf(t: Tracker, a: ListedAgent): Body | null {
  return t.agentStart(a.id, a.type || a.name || 'agent', a.description ?? '')
}

export class Tracker {
  cwdName = ''
  repo = ''
  model = ''
  label: string | undefined
  turnActive = false
  cost = 0
  ctxTokens = 0
  ctxWindow = 0
  limits: Limit[] = []
  private costAtTurnStart = 0
  private agents = new Map<string, AgentSnap>()
  private pending = new Map<string, string | undefined>() // asks a person was shown (perm asked was emitted)
  private candidates = new Map<string, { tool: string; agentId?: string }>() // tool.judge said ask: a dialog may or may not follow
  private reqSeq = 0
  private calls = new Map<string, { tool: string; agentId?: string }>()
  private ended = new Set<string>() // last ENDED_MAX agent ids, so a foreground agent that ended first is not shown afterwards

  start(cwd: string, label?: string, repo?: string): Body {
    this.cwdName = redact(lastSegment(cwd), 60)
    this.repo = redact(repo || lastSegment(cwd), 60)
    this.label = label ? redact(label, 60) : undefined
    return { kind: 'session', cwdName: this.cwdName, repo: this.repo, ...(this.model ? { model: this.model } : {}), ...(this.label ? { label: this.label } : {}) }
  }

  turnStart(cost: number): Body {
    this.turnActive = true
    this.costAtTurnStart = cost
    this.cost = cost
    return { kind: 'turn', phase: 'start' }
  }

  // A refused call never reaches callEnd: whatever the main thread left open is settled here.
  private settleOf(agentId: string | undefined): Body[] {
    const out: Body[] = []
    for (const [id, c] of [...this.candidates]) if (c.agentId === agentId) this.candidates.delete(id)
    for (const [id, owner] of [...this.pending]) {
      if (owner !== agentId) continue
      this.pending.delete(id)
      out.push({ kind: 'perm', phase: 'settled', id, denied: true })
    }
    for (const [id, c] of [...this.calls]) {
      if (c.agentId !== agentId) continue
      this.calls.delete(id)
      const a = c.agentId ? this.agents.get(c.agentId) : undefined
      if (a && a.tool === c.tool) delete a.tool
      out.push({ kind: 'tool', phase: 'end', id, tool: c.tool, ...(c.agentId ? { agentId: c.agentId } : {}) })
    }
    return out
  }

  // The usage figure arrives after the turn began: the cost it started from is the fresh one.
  calibrate(cost: number): void {
    this.cost = cost
    if (this.turnActive) this.costAtTurnStart = cost
  }

  turnEnd(reason: string, cost: number): Body[] {
    reason = redact(reason, 40)
    this.turnActive = false
    const settled = this.settleOf(undefined)
    const added = Math.max(0, cost - this.costAtTurnStart)
    this.cost = cost
    return [...settled, { kind: 'turn', phase: 'end', reason, costAdded: Math.round(added * 100) / 100, cost: Math.round(cost * 100) / 100 }]
  }

  step(agentId: string | undefined, model: string | undefined, ctxTokens: number | undefined, ctxWindow: number | undefined): Body | null {
    if (agentId) return null
    if (model) this.model = redact(model, 60)
    if (ctxTokens !== undefined) this.ctxTokens = ctxTokens
    if (ctxWindow) this.ctxWindow = ctxWindow
    return { kind: 'step', ...(model ? { model: this.model } : {}), ...(ctxTokens !== undefined ? { ctxTokens } : {}), ...(ctxWindow ? { ctxWindow } : {}) }
  }

  agentStart(agentId: string, type: string, desc: string, model?: string): Body | null {
    if (this.ended.has(agentId)) return null
    const a: AgentSnap = { agentId, type: redact(type, 40), desc: redact(desc, 80) }
    this.agents.set(agentId, a)
    return { kind: 'agent', phase: 'start', agentId, type: a.type, desc: a.desc, ...(model ? { model: redact(model, 60) } : {}) }
  }

  agentEnd(agentId: string, reason: string): Body[] {
    reason = redact(reason, 40)
    const settled = this.settleOf(agentId)
    this.ended.add(agentId)
    if (this.ended.size > ENDED_MAX) this.ended.delete(this.ended.values().next().value as string)
    if (!this.agents.delete(agentId)) return settled
    return [...settled, { kind: 'agent', phase: 'end', agentId, reason }]
  }

  // The listed running agents become the agent set: missing ones start, vanished ones end (their asks and calls settle).
  // A running agent whose progress label (AgentInfo.label, else its description) differs from what was last sent gets one task body.
  reconcile(list: ListedAgent[]): Body[] {
    const active = list.filter((a) => a && typeof a.id === 'string' && a.id && ACTIVE.has(String(a.status)))
    const out: Body[] = []
    const ids = new Set(active.map((a) => a.id))
    for (const id of [...this.agents.keys()]) if (!ids.has(id)) out.push(...this.agentEnd(id, 'gone'))
    for (const a of active) if (!this.agents.has(a.id)) {
      const b = startOf(this, a)
      if (b) out.push(b)
    }
    for (const a of active) {
      const snap = this.agents.get(a.id)
      if (!snap) continue
      const text = redact(a.label || a.description || '', TASK_MAX)
      if (text && text !== (snap.task ?? snap.desc)) {
        snap.task = text
        out.push({ kind: 'agent', phase: 'task', agentId: a.id, text })
      }
    }
    return out
  }

  // True for an agent id nobody has started and nobody has ended.
  unseen(agentId: string): boolean {
    return !this.agents.has(agentId) && !this.ended.has(agentId)
  }

  // First sight of an agent id that never spawned here (loaded mid-session, resumed teammate).
  firstSight(agentId: string, list: ListedAgent[]): Body[] {
    if (!this.unseen(agentId)) return []
    const a = list.find((x) => x && x.id === agentId && ACTIVE.has(String(x.status)))
    const b = a ? startOf(this, a) : null
    return b ? [b] : []
  }

  check(id: string, tool: string, decision: unknown, agentId?: string): Body | null {
    // Auto mode settles some asks with nobody to answer: only a permission dialog (requested) raises the hand.
    if (decision !== 'ask' || !id) return null
    this.candidates.set(id, { tool, ...(agentId ? { agentId } : {}) })
    if (this.candidates.size > 100) this.candidates.delete(this.candidates.keys().next().value as string)
    return null
  }

  isCandidate(id: string): boolean {
    return this.candidates.has(id)
  }

  candidateIds(): string[] {
    return [...this.candidates.keys()]
  }

  // The grace delay passed with the call still waiting: a dialog is most likely showing.
  promote(id: string): Body | null {
    const c = this.candidates.get(id)
    return c ? this.requested(c.tool, c.agentId, id) : null
  }

  // The tool is running, so nobody is being asked any more: a silent candidate goes, a raised ask settles as allowed.
  ran(id: string): Body[] {
    this.candidates.delete(id)
    if (!this.pending.delete(id)) return []
    return [{ kind: 'perm', phase: 'settled', id, denied: false }]
  }

  // A permission dialog is (or is taken to be) showing for this call: the grace timer promotes a candidate through here. The id is the call's when known, else the
  // latest candidate of the same tool and thread, else a made-up one that the step or turn end settles.
  requested(tool: string, agentId?: string, id?: string): Body | null {
    let key = id && this.candidates.has(id) ? id : undefined
    if (!key) for (const [cid, c] of this.candidates) if (c.tool === tool && c.agentId === agentId) key = cid
    // already raised by the other signal (notification first, then the request): nothing to add
    if (!key && !id) for (const owner of this.pending.values()) if (owner === agentId) return null
    const useId = key ?? (id || `req-${this.reqSeq++}`)
    this.candidates.delete(useId)
    if (this.pending.has(useId)) return null
    this.pending.set(useId, agentId)
    return { kind: 'perm', phase: 'ask', id: useId, tool: redact(tool, 60) }
  }

  // All calls of one model step finish before the next step of the same thread: what is still asked at a step is refused.
  stepStart(agentId?: string): Body[] {
    return this.settleOf(agentId)
  }

  // Auto mode's classifier decides an ask with no person: allow and deny settle it now, ask stays for a person.
  judged(id: string, decision: unknown): Body[] {
    if (decision !== 'allow' && decision !== 'deny') return []
    this.candidates.delete(id)
    if (!this.pending.delete(id)) return []
    return [{ kind: 'perm', phase: 'settled', id, denied: decision === 'deny' }]
  }

  callStart(id: string, tool: string, agentId: string | undefined, to: string | undefined): Body[] {
    tool = redact(tool, 60)
    this.calls.set(id, { tool, ...(agentId ? { agentId } : {}) })
    const a = agentId ? this.agents.get(agentId) : undefined
    if (a) a.tool = tool
    return [{ kind: 'tool', phase: 'start', id, tool, ...(agentId ? { agentId } : {}), ...(tool === 'SendMessage' && to ? { to: redact(to, 60) } : {}) }]
  }

  // failed: the tool answered with an error. A refused call (denied) is a failure too. Only the flag leaves, never the error.
  callEnd(id: string, denied: boolean, failed = false): Body[] {
    const out: Body[] = []
    this.candidates.delete(id)
    if (this.pending.delete(id)) out.push({ kind: 'perm', phase: 'settled', id, denied })
    const c = this.calls.get(id)
    this.calls.delete(id)
    if (c) {
      const a = c.agentId ? this.agents.get(c.agentId) : undefined
      if (a && a.tool === c.tool) delete a.tool
      out.push({ kind: 'tool', phase: 'end', id, tool: c.tool, ...(c.agentId ? { agentId: c.agentId } : {}), ...(denied || failed ? { ok: false as const } : {}) })
    }
    return out
  }

  received(agentId?: string): Body {
    return { kind: 'msg', phase: 'in', ...(agentId ? { agentId } : {}) }
  }

  bye(reason: string): Body {
    reason = redact(reason, 40)
    if (reason === 'clear') {
      this.agents.clear()
      this.pending.clear()
      this.candidates.clear()
      this.calls.clear()
      this.ended.clear()
      this.turnActive = false
    }
    return { kind: 'bye', reason }
  }

  heartbeat(): Body {
    return {
      kind: 'hb', agents: [...this.agents.values()].map((a) => ({ ...a })), turnActive: this.turnActive, pendingPerms: [...this.pending.keys()],
      ctxTokens: this.ctxTokens, ctxWindow: this.ctxWindow, cost: this.cost, cwdName: this.cwdName, ...(this.repo ? { repo: this.repo } : {}), model: this.model,
      ...(this.label ? { label: this.label } : {}),
      ...(this.limits.length > 0 ? { limits: this.limits.map((l) => ({ ...l })) } : {}),
    }
  }
}
