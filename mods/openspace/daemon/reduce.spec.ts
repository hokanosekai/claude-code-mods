import { describe, expect, test } from 'bun:test'

import { TASK_MAX, parseEvent, type Body, type WireEvent } from '../shared/wire'
import { MAX_SESSIONS, emptyState, noEffects, patches, reduce, relayout, resolveTo, seatFor, statusOf, view, type Session, type State } from './reduce'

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
  test('the 17th session waits in the corridor and takes the first seat freed', () => {
    const st = emptyState()
    for (let p = 1; p <= 17; p++) feed(st, ev({ kind: 'session', cwdName: `s${p}`, repo: `r${p}` }, { pid: p }))
    expect(one(st, 17).seat).toBeNull()
    const fx = feed(st, ev({ kind: 'bye', reason: 'exit' }, { pid: 5 }))
    expect(one(st, 17).seat).toBe(1)
    expect(fx.changed.has(17)).toBe(true)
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

describe('seats by repo island', () => {
  const join = (st: State, pid: number, repo: string) => feed(st, ev({ kind: 'session', cwdName: repo, repo }, { pid }))
  const seatOf = (st: State, pid: number) => st.sessions.get(pid)!.seat
  // a session of repo a built apart (own maps), seated by the test
  const fresh = (st: State, pid: number): Session => {
    const other = emptyState()
    feed(other, ev({ kind: 'session', cwdName: 'a', repo: 'a' }, { pid }))
    return { ...one(other, pid), arrivedAt: one(st, 1).arrivedAt }
  }

  test('the first session takes island 0, another repo an empty island', () => {
    const st = emptyState()
    join(st, 1, 'a')
    join(st, 2, 'b')
    expect([seatOf(st, 1), seatOf(st, 2)]).toEqual([0, 4])
  })
  test('the same repo fills its island, then spills to the next empty island', () => {
    const st = emptyState()
    join(st, 1, 'a')
    join(st, 2, 'b')
    // two live sessions of one repo share a floor of their own now, so seat the rest of floor 0 by hand
    for (const pid of [3, 4, 5]) st.sessions.set(pid, { ...fresh(st, pid), seat: seatFor(st, 0, 'a') })
    expect([3, 4, 5].map((p) => seatOf(st, p))).toEqual([1, 2, 3])
    expect(seatFor(st, 0, 'a')).toBe(8)
  })
  test('with no empty island left, any free seat, lowest first', () => {
    const st = emptyState()
    for (let p = 1; p <= 16; p++) join(st, p, `r${p}`)
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16].map((p) => seatOf(st, p))).toEqual([0, 4, 8, 12, 1, 2, 3, 5, 6, 7, 9, 10, 11, 13, 14, 15])
  })
  test('a session joins the island of its repo even when it is not the lowest one', () => {
    const st = emptyState()
    join(st, 1, 'a')
    join(st, 2, 'b')
    join(st, 3, 'c')
    expect(seatFor(st, 0, 'b')).toBe(5)
  })
  test('the repo falls back to the folder name', () => {
    const st = emptyState()
    feed(st, ev({ kind: 'session', cwdName: 'infra' }))
    expect(one(st).repo).toBe('infra')
    expect(view(one(st)).repo).toBe('infra')
  })
  test('a session first seen through a turn event has no seat until a heartbeat names its repo', () => {
    const st = emptyState()
    feed(st, ev({ kind: 'turn', phase: 'start' }))
    expect(one(st).seat).toBeNull()
    feed(st, ev({ kind: 'hb', agents: [], turnActive: true, pendingPerms: [], ctxTokens: 0, ctxWindow: 0, cost: 0, cwdName: 'infra', model: '', repo: 'mono' }))
    expect(one(st).seat).toBe(0)
    expect(one(st).repo).toBe('mono')
  })
  test('an unplaced session does not take a freed seat before it is placed', () => {
    const st = emptyState()
    for (let p = 1; p <= 16; p++) join(st, p, `r${p}`)
    feed(st, ev({ kind: 'turn', phase: 'start' }, { pid: 99 }))
    feed(st, ev({ kind: 'bye', reason: 'exit' }, { pid: 1 }))
    expect(one(st, 99).seat).toBeNull()
    feed(st, ev({ kind: 'hb', agents: [], turnActive: true, pendingPerms: [], ctxTokens: 0, ctxWindow: 0, cost: 0, cwdName: 'z', model: '', repo: 'z' }, { pid: 99 }))
    expect(one(st, 99).seat).toBe(0)
  })
  test('the view carries sid and repo', () => {
    const st = emptyState()
    feed(st, ev({ kind: 'session', cwdName: 'app', repo: 'mono' }))
    expect(view(one(st))).toMatchObject({ sid: 's1', repo: 'mono' })
  })
})

describe('idleSince', () => {
  test('arrival, then the end of the last turn, null while busy', () => {
    const st = emptyState()
    reduce(st, ev({ kind: 'session', cwdName: 'a' }), 1000)
    expect(view(one(st)).idleSince).toBe(1000)
    reduce(st, ev({ kind: 'turn', phase: 'start' }), 2000)
    expect(view(one(st)).idleSince).toBeNull()
    reduce(st, ev({ kind: 'turn', phase: 'end' }), 5000)
    expect(view(one(st)).idleSince).toBe(5000)
  })
  test('a pending ask keeps the session busy until it settles', () => {
    const st = emptyState()
    reduce(st, ev({ kind: 'session', cwdName: 'a' }), 1000)
    reduce(st, ev({ kind: 'turn', phase: 'start' }), 2000)
    reduce(st, ev({ kind: 'perm', phase: 'ask', id: 'p1', tool: 'Bash' }), 2500)
    reduce(st, ev({ kind: 'turn', phase: 'end' }), 3000)
    expect(view(one(st)).idleSince).toBeNull()
    reduce(st, ev({ kind: 'perm', phase: 'settled', id: 'p1', denied: true }), 4000)
    expect(view(one(st)).idleSince).toBe(4000)
  })
  test('a heartbeat that ends the turn, and /clear, also start the idle time', () => {
    const st = emptyState()
    reduce(st, ev({ kind: 'session', cwdName: 'a' }), 1000)
    reduce(st, ev({ kind: 'turn', phase: 'start' }), 2000)
    reduce(st, ev({ kind: 'hb', agents: [], turnActive: false, pendingPerms: [], ctxTokens: 0, ctxWindow: 0, cost: 0, cwdName: 'a', model: '' }), 6000)
    expect(view(one(st)).idleSince).toBe(6000)
    reduce(st, ev({ kind: 'turn', phase: 'start' }), 7000)
    reduce(st, ev({ kind: 'bye', reason: 'clear' }), 8000)
    expect(view(one(st)).idleSince).toBe(8000)
  })
  test('a stale session shows no idle time', () => {
    const st = emptyState()
    reduce(st, ev({ kind: 'session', cwdName: 'a' }), 1000)
    one(st).stale = true
    expect(view(one(st)).idleSince).toBeNull()
  })
})

describe('agent task', () => {
  test('a task body sets the text on that agent only, an unknown agent is ignored', () => {
    const st = emptyState()
    feed(st, ev({ kind: 'agent', phase: 'start', agentId: 'a1', type: 'Explore', desc: 'find walls' }), ev({ kind: 'agent', phase: 'task', agentId: 'a1', text: 'reading 3 files' }), ev({ kind: 'agent', phase: 'task', agentId: 'ghost', text: 'x' }))
    expect(view(one(st)).agents).toEqual([{ id: 'a1', type: 'Explore', desc: 'find walls', task: 'reading 3 files', startedAt: 1000 }])
  })
  test('a heartbeat takes the task it carries and keeps the one it omits', () => {
    const st = emptyState()
    const hb = (agents: object[]) => ev({ kind: 'hb', agents, turnActive: true, pendingPerms: [], ctxTokens: 0, ctxWindow: 0, cost: 0, cwdName: 'a', model: '' } as any)
    feed(st, ev({ kind: 'agent', phase: 'start', agentId: 'a1', type: 'Explore', desc: 'd' }), ev({ kind: 'agent', phase: 'task', agentId: 'a1', text: 'first' }))
    feed(st, hb([{ agentId: 'a1', type: 'Explore', desc: 'd' }]))
    expect(one(st).agents.get('a1')!.task).toBe('first')
    feed(st, hb([{ agentId: 'a1', type: 'Explore', desc: 'd', task: 'second' }]))
    expect(one(st).agents.get('a1')!.task).toBe('second')
  })
  test('a task change adds nothing to the recent events', () => {
    const st = emptyState()
    feed(st, ev({ kind: 'agent', phase: 'start', agentId: 'a1', type: 'x', desc: '' }))
    const before = one(st).recent.length
    feed(st, ev({ kind: 'agent', phase: 'task', agentId: 'a1', text: 'busy' }))
    expect(one(st).recent.length).toBe(before)
  })
})

describe('stale recovery and caps', () => {
  test('an idle session back from a stale window starts its idle time again', () => {
    const st = emptyState()
    reduce(st, ev({ kind: 'session', cwdName: 'a' }), 1000)
    one(st).stale = true
    reduce(st, ev({ kind: 'hb', agents: [], turnActive: false, pendingPerms: [], ctxTokens: 0, ctxWindow: 0, cost: 0, cwdName: 'a', model: '' }), 900000)
    expect(view(one(st)).idleSince).toBe(900000)
  })
  test('a busy session back from stale keeps no idle time', () => {
    const st = emptyState()
    reduce(st, ev({ kind: 'session', cwdName: 'a' }), 1000)
    one(st).stale = true
    reduce(st, ev({ kind: 'turn', phase: 'start' }), 5000)
    expect(view(one(st)).idleSince).toBeNull()
  })
  test('the hb repo and the hb agent task are cut', () => {
    const st = emptyState()
    const body: any = { kind: 'hb', agents: [{ agentId: 'a1', type: 'x', desc: '', task: 'y'.repeat(200) }], turnActive: true, pendingPerms: [], ctxTokens: 0, ctxWindow: 0, cost: 0, cwdName: 'a', model: '', repo: 'r'.repeat(90) }
    const parsed: any = parseEvent({ pid: 42, sid: 's1', epoch: 1, seq: 0, ...body })
    reduce(st, parsed, 1000)
    expect(Array.from(one(st).repo).length).toBe(60)
    expect(Array.from(one(st).agents.get('a1')!.task!).length).toBe(TASK_MAX)
  })
})

describe('placement and bounds', () => {
  test('a session with no repo and no folder is not placed until one arrives', () => {
    const st = emptyState()
    feed(st, ev({ kind: 'session', cwdName: '' }))
    expect(one(st).seat).toBeNull()
    feed(st, ev({ kind: 'hb', agents: [], turnActive: false, pendingPerms: [], ctxTokens: 0, ctxWindow: 0, cost: 0, cwdName: 'app', model: '' }))
    expect(one(st).seat).toBe(0)
  })
  test('a placed session keeps its seat when its repo changes', () => {
    const st = emptyState()
    feed(st, ev({ kind: 'session', cwdName: 'a', repo: 'a' }))
    feed(st, ev({ kind: 'session', cwdName: 'b', repo: 'b' }, { pid: 2 }))
    feed(st, ev({ kind: 'hb', agents: [], turnActive: false, pendingPerms: [], ctxTokens: 0, ctxWindow: 0, cost: 0, cwdName: 'a', model: '', repo: 'b' }))
    expect(one(st).seat).toBe(0)
    expect(one(st).repo).toBe('b')
  })
  test('sessions are capped, a new pid past the cap is ignored', () => {
    const st = emptyState()
    for (let p = 1; p <= MAX_SESSIONS + 5; p++) feed(st, ev({ kind: 'session', cwdName: 'a' }, { pid: p }))
    expect(st.sessions.size).toBe(MAX_SESSIONS)
    expect(st.sessions.has(MAX_SESSIONS + 1)).toBe(false)
  })
})

describe('tool failures', () => {
  const failing = (st: State, over: Partial<WireEvent> = {}, now = 5000) => {
    reduce(st, ev({ kind: 'tool', phase: 'start', id: 'x', tool: 'Bash' }, over), now - 100)
    reduce(st, ev({ kind: 'tool', phase: 'end', id: 'x', tool: 'Bash', ok: false }, over), now)
  }
  test('a failed main-thread call is stamped on the view, and a good one leaves it alone', () => {
    const st = emptyState()
    feed(st, ev({ kind: 'session', cwdName: 'a' }), ev({ kind: 'turn', phase: 'start' }))
    expect(view(one(st)).lastToolFailedAt).toBeNull()
    reduce(st, ev({ kind: 'tool', phase: 'start', id: 'g', tool: 'Read' }), 2000)
    reduce(st, ev({ kind: 'tool', phase: 'end', id: 'g', tool: 'Read' }), 2100)
    expect(view(one(st)).lastToolFailedAt).toBeNull()
    failing(st)
    expect(view(one(st)).lastToolFailedAt).toBe(5000)
  })
  test('a failure shows in the patch of the session, never any text', () => {
    const st = emptyState()
    feed(st, ev({ kind: 'session', cwdName: 'a' }), ev({ kind: 'turn', phase: 'start' }))
    const fx = noEffects()
    reduce(st, ev({ kind: 'tool', phase: 'start', id: 'x', tool: 'Bash' }), 4000, fx)
    reduce(st, ev({ kind: 'tool', phase: 'end', id: 'x', tool: 'Bash', ok: false }), 5000, fx)
    const [p] = patches(st, fx)
    expect(p).toMatchObject({ kind: 'session', session: { lastToolFailedAt: 5000 } })
  })
  test('a subagent failure does not count: the smoke is for the session desk', () => {
    const st = emptyState()
    feed(st, ev({ kind: 'session', cwdName: 'a' }), ev({ kind: 'turn', phase: 'start' }), ev({ kind: 'agent', phase: 'start', agentId: 'g', type: 'Explore', desc: '' }))
    failing(st, { agentId: 'g' } as Partial<WireEvent>)
    expect(view(one(st)).lastToolFailedAt).toBeNull()
  })
  test('the stamp goes with the turn, and with /clear', () => {
    const st = emptyState()
    feed(st, ev({ kind: 'session', cwdName: 'a' }), ev({ kind: 'turn', phase: 'start' }))
    failing(st)
    reduce(st, ev({ kind: 'turn', phase: 'end', reason: 'answer' }), 6000)
    expect(view(one(st)).lastToolFailedAt).toBeNull()
    reduce(st, ev({ kind: 'turn', phase: 'start' }), 7000)
    failing(st, {}, 8000)
    reduce(st, ev({ kind: 'bye', reason: 'clear' }), 9000)
    expect(view(one(st)).lastToolFailedAt).toBeNull()
  })
  test('a new turn that starts without an end clears a stale stamp', () => {
    const st = emptyState()
    feed(st, ev({ kind: 'session', cwdName: 'a' }), ev({ kind: 'turn', phase: 'start' }))
    failing(st)
    expect(view(one(st)).lastToolFailedAt).toBe(5000)
    reduce(st, ev({ kind: 'turn', phase: 'start' }), 6000)
    expect(view(one(st)).lastToolFailedAt).toBeNull()
  })
})

describe('floors', () => {
  const join = (st: State, pid: number, repo: string, now: number) => reduce(st, ev({ kind: 'session', cwdName: repo, repo }, { pid }), now)
  test('a repo gets a floor with its second live session, both move to it and are seated there', () => {
    const st = emptyState()
    join(st, 1, 'mono', 1000)
    expect(view(one(st, 1)).floor).toBe(0)
    join(st, 2, 'mono', 2000)
    expect([one(st, 1), one(st, 2)].map((x) => view(x).floor)).toEqual([1, 1])
    expect([one(st, 1).seat, one(st, 2).seat]).toEqual([0, 1])
  })
  test('seats are per floor: a lone session on floor 0 takes seat 0 again', () => {
    const st = emptyState()
    join(st, 1, 'mono', 1000)
    join(st, 2, 'mono', 2000)
    join(st, 3, 'solo', 3000)
    expect(view(one(st, 3)).floor).toBe(0)
    expect(one(st, 3).seat).toBe(0)
  })
  test('a floor goes when its repo drops under 2: the survivor is back on floor 0 with a seat there', () => {
    const st = emptyState()
    join(st, 1, 'mono', 1000)
    join(st, 2, 'mono', 2000)
    reduce(st, ev({ kind: 'bye', reason: 'exit' }, { pid: 2 }), 3000)
    expect(view(one(st, 1)).floor).toBe(0)
    expect(one(st, 1).seat).toBe(0)
  })
  test('a stale session does not count: the floor goes, the pair is back on floor 0', () => {
    const st = emptyState()
    join(st, 1, 'mono', 1000)
    join(st, 2, 'mono', 2000)
    one(st, 2).stale = true
    relayout(st, noEffects())
    expect([one(st, 1), one(st, 2)].map((x) => view(x).floor)).toEqual([0, 0])
  })
  test('a full floor leaves the session standing, as a full room does', () => {
    const st = emptyState()
    for (let p = 1; p <= 17; p++) join(st, p, 'mono', 1000 + p)
    expect(st.sessions.size).toBe(17)
    expect([...st.sessions.values()].every((x) => x.floor === 1)).toBe(true)
    expect([...st.sessions.values()].filter((x) => x.seat === null).length).toBe(1)
  })
  test('a floor change shows in the patch of every moved session', () => {
    const st = emptyState()
    join(st, 1, 'mono', 1000)
    const fx = noEffects()
    reduce(st, ev({ kind: 'session', cwdName: 'mono', repo: 'mono' }, { pid: 2 }), 2000, fx)
    const out = patches(st, fx).flatMap((p) => (p.kind === 'session' ? [p.session.pid + ':' + p.session.floor] : []))
    expect(out.sort()).toEqual(['1:1', '2:1'])
  })
})

describe('floor numbers stay while their repo lives', () => {
  const join = (st: State, pid: number, repo: string, now: number) => reduce(st, ev({ kind: 'session', cwdName: repo, repo }, { pid }), now)
  const floorOfPid = (st: State, pid: number) => one(st, pid).floor
  test('an older session leaving does not swap two floors', () => {
    const st = emptyState()
    join(st, 1, 'a', 1000)
    join(st, 2, 'a', 2000)
    join(st, 3, 'b', 3000)
    join(st, 4, 'b', 4000)
    join(st, 5, 'a', 5000)
    expect([2, 4].map((p) => floorOfPid(st, p))).toEqual([1, 2])
    reduce(st, ev({ kind: 'bye', reason: 'exit' }, { pid: 1 }), 6000)
    expect([2, 3, 4, 5].map((p) => floorOfPid(st, p))).toEqual([1, 2, 2, 1])
  })
  test('a repo that drops to one and comes back gets a fresh birth', () => {
    const st = emptyState()
    join(st, 1, 'a', 1000)
    join(st, 2, 'a', 2000)
    join(st, 3, 'b', 3000)
    join(st, 4, 'b', 4000)
    reduce(st, ev({ kind: 'bye', reason: 'exit' }, { pid: 2 }), 5000)
    join(st, 5, 'a', 6000)
    expect([1, 5, 3, 4].map((p) => floorOfPid(st, p))).toEqual([2, 2, 1, 1])
  })
})

describe('floor teardown on a stale session', () => {
  const join = (st: State, pid: number, repo: string, now: number) => reduce(st, ev({ kind: 'session', cwdName: repo, repo }, { pid }), now)
  const floors = (st: State, pids: number[]) => pids.map((p) => one(st, p).floor)
  test('a stale session takes its floor down at once, and back live it is re-derived in birth order', () => {
    const st = emptyState()
    join(st, 1, 'a', 1000)
    join(st, 2, 'a', 2000)
    join(st, 3, 'b', 3000)
    join(st, 4, 'b', 4000)
    expect(floors(st, [1, 2, 3, 4])).toEqual([1, 1, 2, 2])
    one(st, 2).stale = true
    relayout(st, noEffects())
    expect(floors(st, [1, 2, 3, 4])).toEqual([0, 0, 1, 1])
    join(st, 2, 'a', 5000)
    expect(one(st, 2).stale).toBe(false)
    expect(floors(st, [1, 2, 3, 4])).toEqual([1, 1, 2, 2])
  })
})

describe('limits on the heartbeat', () => {
  const hb = (over: object = {}) => ev({ kind: 'hb', agents: [], turnActive: false, pendingPerms: [], ctxTokens: 0, ctxWindow: 0, cost: 0, cwdName: 'a', model: 'm', ...over } as Body)
  test('a heartbeat with limits stores them and when they came; one without leaves them alone', () => {
    const st = emptyState()
    reduce(st, hb({ limits: [{ kind: 'five_hour', pct: 40 }] }), 5000)
    expect(one(st).limits).toEqual([{ kind: 'five_hour', pct: 40 }])
    expect(one(st).limitsAt).toBe(5000)
    reduce(st, hb(), 6000)
    expect(one(st).limits).toEqual([{ kind: 'five_hour', pct: 40 }])
    expect(one(st).limitsAt).toBe(5000)
  })
})
