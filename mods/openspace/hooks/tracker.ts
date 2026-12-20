// What the mod knows about its session, and the wire bodies each engine fact turns into. No engine calls here.
import type { AgentSnap, Body } from '../shared/wire'
import { lastSegment, redact } from './redact'

export class Tracker {
  cwdName = ''
  model = ''
  label: string | undefined
  turnActive = false
  cost = 0
  ctxTokens = 0
  ctxWindow = 0
  private costAtTurnStart = 0
  private agents = new Map<string, AgentSnap>()
  private pending = new Map<string, string | undefined>()
  private calls = new Map<string, { tool: string; agentId?: string }>()

  start(cwd: string, label?: string): Body {
    this.cwdName = redact(lastSegment(cwd), 60)
    this.label = label ? redact(label, 60) : undefined
    return { kind: 'session', cwdName: this.cwdName, ...(this.model ? { model: this.model } : {}), ...(this.label ? { label: this.label } : {}) }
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

  turnEnd(reason: string, cost: number): Body[] {
    this.turnActive = false
    const settled = this.settleOf(undefined)
    const added = Math.max(0, cost - this.costAtTurnStart)
    this.cost = cost
    return [...settled, { kind: 'turn', phase: 'end', reason, costAdded: Math.round(added * 100) / 100 }]
  }

  step(agentId: string | undefined, model: string | undefined, ctxTokens: number | undefined, ctxWindow: number | undefined): Body | null {
    if (agentId) return null
    if (model) this.model = model
    if (ctxTokens !== undefined) this.ctxTokens = ctxTokens
    if (ctxWindow) this.ctxWindow = ctxWindow
    return { kind: 'step', ...(model ? { model } : {}), ...(ctxTokens !== undefined ? { ctxTokens } : {}), ...(ctxWindow ? { ctxWindow } : {}) }
  }

  agentStart(agentId: string, type: string, desc: string, model?: string): Body {
    const a: AgentSnap = { agentId, type: redact(type, 40), desc: redact(desc, 80) }
    this.agents.set(agentId, a)
    return { kind: 'agent', phase: 'start', agentId, type: a.type, desc: a.desc, ...(model ? { model } : {}) }
  }

  agentEnd(agentId: string, reason: string): Body[] {
    if (!this.agents.has(agentId)) return []
    const settled = this.settleOf(agentId)
    this.agents.delete(agentId)
    return [...settled, { kind: 'agent', phase: 'end', agentId, reason }]
  }

  check(id: string, tool: string, decision: unknown, agentId?: string): Body | null {
    if (decision !== 'ask' || !id) return null
    this.pending.set(id, agentId)
    return { kind: 'perm', phase: 'ask', id, tool }
  }

  callStart(id: string, tool: string, agentId: string | undefined, to: string | undefined): Body[] {
    this.calls.set(id, { tool, ...(agentId ? { agentId } : {}) })
    const a = agentId ? this.agents.get(agentId) : undefined
    if (a) a.tool = tool
    return [{ kind: 'tool', phase: 'start', id, tool, ...(agentId ? { agentId } : {}), ...(tool === 'SendMessage' && to ? { to: redact(to, 60) } : {}) }]
  }

  callEnd(id: string, denied: boolean): Body[] {
    const out: Body[] = []
    if (this.pending.delete(id)) out.push({ kind: 'perm', phase: 'settled', id, denied })
    const c = this.calls.get(id)
    this.calls.delete(id)
    if (c) {
      const a = c.agentId ? this.agents.get(c.agentId) : undefined
      if (a && a.tool === c.tool) delete a.tool
      out.push({ kind: 'tool', phase: 'end', id, tool: c.tool, ...(c.agentId ? { agentId: c.agentId } : {}) })
    }
    return out
  }

  bye(reason: string): Body {
    if (reason === 'clear') {
      this.agents.clear()
      this.pending.clear()
      this.calls.clear()
      this.turnActive = false
    }
    return { kind: 'bye', reason }
  }

  heartbeat(): Body {
    return {
      kind: 'hb', agents: [...this.agents.values()].map((a) => ({ ...a })), turnActive: this.turnActive, pendingPerms: [...this.pending.keys()],
      ctxTokens: this.ctxTokens, ctxWindow: this.ctxWindow, cost: this.cost, cwdName: this.cwdName, model: this.model,
      ...(this.label ? { label: this.label } : {}),
    }
  }
}
