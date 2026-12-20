import { describe, expect, test } from 'bun:test'

import type { Body, WireEvent } from '../shared/wire'
import { emptyState, noEffects, patches, reduce, resolveTo, statusOf, type State } from './reduce'

let seq = 0
const ev = (body: Body, over: Partial<WireEvent> = {}): WireEvent => ({ pid: 42, sid: 's1', epoch: 1, seq: seq++, ...body, ...over } as WireEvent)
const feed = (state: State, ...es: WireEvent[]) => { const fx = noEffects(); for (const e of es) reduce(state, e, 1000, fx); return fx }
const one = (state: State, pid = 42) => state.sessions.get(pid)!

describe('identity and order', () => {
  test('a session event creates a named session on seat 0', () => {
    const st = emptyState()
    feed(st, ev({ kind: 'session', cwdName: 'infra', model: 'opus' }))
    expect(one(st).displayName).toBe('infra')
    expect(one(st).seat).toBe(0)
    expect(statusOf(one(st))).toBe('idle')
  })
  test('the label wins over the folder, and a second session with the same name gets #2', () => {
    const st = emptyState()
    feed(st, ev({ kind: 'session', cwdName: 'repo', label: 'lead' }), ev({ kind: 'session', cwdName: 'lead' }, { pid: 43 }))
    expect(one(st).displayName).toBe('lead')
    expect(one(st, 43).displayName).toBe('lead #2')
  })
  test('the display name stays when the other session leaves', () => {
    const st = emptyState()
    feed(st, ev({ kind: 'session', cwdName: 'x' }), ev({ kind: 'session', cwdName: 'x' }, { pid: 43 }), ev({ kind: 'bye', reason: 'exit' }))
    expect(one(st, 43).displayName).toBe('x #2')
  })
  test('an unknown session is created as "pid N" and named by its first heartbeat', () => {
    const st = emptyState()
    feed(st, ev({ kind: 'turn', phase: 'start' }))
    expect(one(st).displayName).toBe('pid 42')
    feed(st, ev({ kind: 'hb', agents: [], turnActive: true, pendingPerms: [], ctxTokens: 0, ctxWindow: 0, cost: 0, cwdName: 'infra', model: 'opus' }))
    expect(one(st).displayName).toBe('infra')
  })
  test('a replayed seq is ignored, a new epoch starts over', () => {
    const st = emptyState()
    feed(st, ev({ kind: 'session', cwdName: 'a' }, { seq: 5 }), ev({ kind: 'turn', phase: 'start' }, { seq: 5 }))
    expect(one(st).turnActive).toBe(false)
    feed(st, ev({ kind: 'turn', phase: 'start' }, { seq: 0, epoch: 2 }))
    expect(one(st).turnActive).toBe(true)
  })
  test('a bye from an unknown session creates nothing', () => {
    const st = emptyState()
    feed(st, ev({ kind: 'bye', reason: 'exit' }))
    expect(st.sessions.size).toBe(0)
  })
})

describe('activity', () => {
  test('turn start then end; the end clears the tool, adds the cost', () => {
    const st = emptyState()
    feed(st, ev({ kind: 'turn', phase: 'start' }), ev({ kind: 'perm', phase: 'ask', id: 'p1', tool: 'Bash' }), ev({ kind: 'tool', phase: 'start', id: 't1', tool: 'Bash' }))
    expect(statusOf(one(st))).toBe('waiting_perm')
    expect(one(st).tool).toBe('Bash')
    feed(st, ev({ kind: 'perm', phase: 'settled', id: 'p1', denied: false }), ev({ kind: 'turn', phase: 'end', reason: 'answer', costAdded: 0.25 }))
    expect(statusOf(one(st))).toBe('idle')
    expect(one(st).tool).toBeUndefined()
    expect(one(st).cost).toBe(0.25)
  })
  test('a turn end with the absolute cost does not double count a heartbeat that landed mid-turn', () => {
    const st = emptyState()
    feed(st, ev({ kind: 'turn', phase: 'start' }), ev({ kind: 'hb', agents: [], turnActive: true, pendingPerms: [], ctxTokens: 0, ctxWindow: 0, cost: 1, cwdName: 'a', model: '' }))
    feed(st, ev({ kind: 'turn', phase: 'end', reason: 'answer', costAdded: 0.5, cost: 1.5 }))
    expect(one(st).cost).toBe(1.5)
  })
  test('a settled permission goes back to working', () => {
    const st = emptyState()
    feed(st, ev({ kind: 'turn', phase: 'start' }), ev({ kind: 'perm', phase: 'ask', id: 'p1', tool: 'Bash' }), ev({ kind: 'perm', phase: 'settled', id: 'p1', denied: false }))
    expect(statusOf(one(st))).toBe('working')
  })
  test('subagents start, use tools and end', () => {
    const st = emptyState()
    feed(st, ev({ kind: 'agent', phase: 'start', agentId: 'a1', type: 'Explore', desc: 'find walls' }), ev({ kind: 'tool', phase: 'start', id: 't1', tool: 'Grep', agentId: 'a1' }))
    expect(one(st).agents.get('a1')!.tool).toBe('Grep')
    expect(one(st).tool).toBeUndefined()
    feed(st, ev({ kind: 'tool', phase: 'end', id: 't1', tool: 'Grep', agentId: 'a1' }))
    expect(one(st).agents.get('a1')!.tool).toBeUndefined()
    feed(st, ev({ kind: 'agent', phase: 'end', agentId: 'a1', reason: 'answer' }))
    expect(one(st).agents.size).toBe(0)
    expect(one(st).recent[0].text).toBe('subagent Explore done')
  })
  test('a heartbeat replaces agents, permissions, turn and figures', () => {
    const st = emptyState()
    feed(st, ev({ kind: 'agent', phase: 'start', agentId: 'old', type: 'builder', desc: '' }))
    feed(st, ev({ kind: 'hb', agents: [{ agentId: 'a2', type: 'Explore', desc: 'x', tool: 'Read' }], turnActive: true, pendingPerms: ['p9'], ctxTokens: 120, ctxWindow: 200, cost: 3, cwdName: 'infra', model: 'opus' }))
    expect([...one(st).agents.keys()]).toEqual(['a2'])
    expect(statusOf(one(st))).toBe('waiting_perm')
    expect(one(st).cost).toBe(3)
    expect(one(st).ctxTokens).toBe(120)
  })
  test('recent keeps the last 20 events, newest first', () => {
    const st = emptyState()
    for (let i = 0; i < 25; i++) feed(st, ev({ kind: 'tool', phase: 'start', id: `t${i}`, tool: `T${i}` }))
    expect(one(st).recent.length).toBe(20)
    expect(one(st).recent[0].text).toBe('T24')
  })
})

describe('leaving, seats and messages', () => {
  test('bye clear keeps the session and its seat, empties agents', () => {
    const st = emptyState()
    feed(st, ev({ kind: 'session', cwdName: 'a' }), ev({ kind: 'agent', phase: 'start', agentId: 'a1', type: 'x', desc: '' }), ev({ kind: 'bye', reason: 'clear' }))
    expect(one(st).seat).toBe(0)
    expect(one(st).agents.size).toBe(0)
  })
  test('bye exit removes the session and reports it', () => {
    const st = emptyState()
    feed(st, ev({ kind: 'session', cwdName: 'a' }))
    const fx = feed(st, ev({ kind: 'bye', reason: 'exit' }))
    expect(st.sessions.size).toBe(0)
    expect(patches(st, fx)).toEqual([{ kind: 'removed', pid: 42 }])
  })
  test('the 13th session waits in the corridor and takes the first seat freed', () => {
    const st = emptyState()
    for (let p = 1; p <= 13; p++) feed(st, ev({ kind: 'session', cwdName: `s${p}` }, { pid: p }))
    expect(one(st, 13).seat).toBeNull()
    const fx = feed(st, ev({ kind: 'bye', reason: 'exit' }, { pid: 5 }))
    expect(one(st, 13).seat).toBe(4)
    expect(fx.changed.has(13)).toBe(true)
  })
  test('SendMessage records an outbound, no flight yet; resolveTo still matches names', () => {
    const st = emptyState()
    feed(st, ev({ kind: 'session', cwdName: 'infra' }, { pid: 1 }), ev({ kind: 'session', cwdName: 'tensai' }, { pid: 2 }))
    const fx = feed(st, ev({ kind: 'tool', phase: 'start', id: 'm1', tool: 'SendMessage', to: 'Tensai' }, { pid: 1 }))
    expect(fx.flights).toEqual([])
    expect(st.outbound).toEqual([{ from: 1, to: 'Tensai', at: 1000 }])
    expect(resolveTo(st, 1, 'Tensai')).toBe(2)
    expect(resolveTo(st, 1, 'nobody')).toBeNull()
  })
  test('a receive within 5 s pairs with the send: one flight S to R', () => {
    const st = emptyState()
    feed(st, ev({ kind: 'session', cwdName: 'a' }, { pid: 1 }), ev({ kind: 'session', cwdName: 'b' }, { pid: 2 }))
    feed(st, ev({ kind: 'tool', phase: 'start', id: 'm1', tool: 'SendMessage', to: 'session-name-17' }, { pid: 1 }))
    const fx = feed(st, ev({ kind: 'msg', phase: 'in' }, { pid: 2 }))
    expect(fx.flights).toEqual([{ from: 1, to: 2, at: 1000 }])
    expect(st.outbound).toEqual([])
  })
  test('a receive with no outbound makes no flight, nor does one from the sender itself', () => {
    const st = emptyState()
    expect(feed(st, ev({ kind: 'msg', phase: 'in' }, { pid: 2 })).flights).toEqual([])
    feed(st, ev({ kind: 'tool', phase: 'start', id: 'm1', tool: 'SendMessage', to: 'x' }, { pid: 1 }))
    expect(feed(st, ev({ kind: 'msg', phase: 'in' }, { pid: 1 })).flights).toEqual([])
    expect(st.outbound.length).toBe(1)
  })
  test('a receive pairs the most recent send from another pid', () => {
    const st = emptyState()
    feed(st, ev({ kind: 'tool', phase: 'start', id: 'm1', tool: 'SendMessage', to: 'x' }, { pid: 1 }), ev({ kind: 'tool', phase: 'start', id: 'm2', tool: 'SendMessage', to: 'y' }, { pid: 3 }))
    const fx = feed(st, ev({ kind: 'msg', phase: 'in' }, { pid: 2 }))
    expect(fx.flights).toEqual([{ from: 3, to: 2, at: 1000 }])
    expect(st.outbound.map((o) => o.from)).toEqual([1])
  })
  test('a removed session drops its outbound entries', () => {
    const st = emptyState()
    feed(st, ev({ kind: 'tool', phase: 'start', id: 'm1', tool: 'SendMessage', to: 'x' }, { pid: 1 }), ev({ kind: 'bye', reason: 'exit' }, { pid: 1 }))
    expect(st.outbound).toEqual([])
  })
})

describe('hardening', () => {
  test('a packet from an older epoch is ignored', () => {
    const st = emptyState()
    feed(st, ev({ kind: 'session', cwdName: 'a' }, { epoch: 2, seq: 0 }))
    feed(st, ev({ kind: 'turn', phase: 'start' }, { epoch: 1, seq: 9 }))
    expect(one(st).turnActive).toBe(false)
    expect(one(st).epoch).toBe(2)
  })
  test('parallel main tools are tracked by id', () => {
    const st = emptyState()
    feed(st, ev({ kind: 'tool', phase: 'start', id: 'b1', tool: 'Bash' }), ev({ kind: 'tool', phase: 'start', id: 'b2', tool: 'Bash' }))
    feed(st, ev({ kind: 'tool', phase: 'end', id: 'b1', tool: 'Bash' }))
    expect(one(st).tool).toBe('Bash')
    feed(st, ev({ kind: 'tool', phase: 'end', id: 'b2', tool: 'Bash' }))
    expect(one(st).tool).toBeUndefined()
  })
  test('the shown tool is the most recently started one still running', () => {
    const st = emptyState()
    feed(st, ev({ kind: 'tool', phase: 'start', id: 'r', tool: 'Read' }), ev({ kind: 'tool', phase: 'start', id: 'g', tool: 'Grep' }))
    expect(one(st).tool).toBe('Grep')
    feed(st, ev({ kind: 'tool', phase: 'end', id: 'g', tool: 'Grep' }))
    expect(one(st).tool).toBe('Read')
  })
  test('a heartbeat with no active turn clears the main tools', () => {
    const st = emptyState()
    feed(st, ev({ kind: 'tool', phase: 'start', id: 'b1', tool: 'Bash' }))
    feed(st, ev({ kind: 'hb', agents: [], turnActive: false, pendingPerms: [], ctxTokens: 0, ctxWindow: 0, cost: 0, cwdName: 'a', model: '' }))
    expect(one(st).tool).toBeUndefined()
  })
  test('bye clear empties the tools', () => {
    const st = emptyState()
    feed(st, ev({ kind: 'tool', phase: 'start', id: 'b1', tool: 'Bash' }), ev({ kind: 'bye', reason: 'clear' }))
    expect(one(st).tool).toBeUndefined()
    feed(st, ev({ kind: 'tool', phase: 'end', id: 'b1', tool: 'Bash' }))
    expect(one(st).tool).toBeUndefined()
  })
  test('agents are capped at 50, extra ones dropped', () => {
    const st = emptyState()
    for (let i = 0; i < 55; i++) feed(st, ev({ kind: 'agent', phase: 'start', agentId: `a${i}`, type: 'x', desc: '' }))
    expect(one(st).agents.size).toBe(50)
    expect(one(st).agents.has('a54')).toBe(false)
  })
  test('pending permissions are capped at 50', () => {
    const st = emptyState()
    for (let i = 0; i < 55; i++) feed(st, ev({ kind: 'perm', phase: 'ask', id: `p${i}`, tool: 'Bash' }))
    expect(one(st).pendingPerms.size).toBe(50)
  })
  test('a heartbeat is capped too', () => {
    const st = emptyState()
    const agents = Array.from({ length: 60 }, (_, i) => ({ agentId: `a${i}`, type: 'x', desc: '' }))
    const pendingPerms = Array.from({ length: 60 }, (_, i) => `p${i}`)
    feed(st, ev({ kind: 'hb', agents, turnActive: true, pendingPerms, ctxTokens: 0, ctxWindow: 0, cost: 0, cwdName: 'a', model: '' }))
    expect(one(st).agents.size).toBe(50)
    expect(one(st).pendingPerms.size).toBe(50)
  })
})

describe('pending asks', () => {
  test('a turn end does not settle asks, only a settled event does', () => {
    const st = emptyState()
    feed(st, ev({ kind: 'turn', phase: 'start' }), ev({ kind: 'perm', phase: 'ask', id: 'p1', tool: 'Bash' }), ev({ kind: 'turn', phase: 'end' }))
    expect(statusOf(one(st))).toBe('waiting_perm')
    feed(st, ev({ kind: 'perm', phase: 'settled', id: 'p1', denied: false }))
    expect(statusOf(one(st))).toBe('idle')
  })
})
