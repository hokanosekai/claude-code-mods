import { describe, expect, test } from 'bun:test'

import { ISLAND_SIZE, ISLANDS, MAX_STR, SEATS, TASK_MAX, islandOf, parseEvent } from './wire'

const base = { pid: 42, sid: 's1', epoch: 1, seq: 0 }

describe('parseEvent', () => {
  test('a session event keeps its fields', () => {
    expect(parseEvent({ ...base, kind: 'session', cwdName: 'infra', model: 'opus', label: 'lead' })).toEqual({ ...base, kind: 'session', cwdName: 'infra', model: 'opus', label: 'lead' })
  })
  test('a bad pid, a missing seq or an unknown kind is refused', () => {
    expect(parseEvent({ ...base, pid: 0, kind: 'bye', reason: 'exit' })).toBeNull()
    expect(parseEvent({ pid: 42, sid: 's', epoch: 1, kind: 'bye' })).toBeNull()
    expect(parseEvent({ ...base, kind: 'nope' })).toBeNull()
    expect(parseEvent('x')).toBeNull()
  })
  test('strings are cut to MAX_STR', () => {
    const e: any = parseEvent({ ...base, kind: 'session', cwdName: 'x'.repeat(500) })
    expect(e.cwdName.length).toBe(MAX_STR)
  })
  test('a tool event needs id, tool and a phase', () => {
    expect(parseEvent({ ...base, kind: 'tool', phase: 'start', id: 't1', tool: 'Bash' })).toEqual({ ...base, kind: 'tool', phase: 'start', id: 't1', tool: 'Bash' })
    expect(parseEvent({ ...base, kind: 'tool', phase: 'middle', id: 't1', tool: 'Bash' })).toBeNull()
  })
  test('a heartbeat drops malformed agents and keeps the rest', () => {
    const e: any = parseEvent({ ...base, kind: 'hb', agents: [{ agentId: 'a1', type: 'Explore', desc: 'find' }, { type: 'x' }, 7], turnActive: true, pendingPerms: ['p1', 3], ctxTokens: 10, ctxWindow: 200, cost: 1.5, cwdName: 'infra', model: 'opus' })
    expect(e.agents).toEqual([{ agentId: 'a1', type: 'Explore', desc: 'find' }])
    expect(e.pendingPerms).toEqual(['p1'])
    expect(e.turnActive).toBe(true)
  })
  test('perm settled reads denied strictly', () => {
    const e: any = parseEvent({ ...base, kind: 'perm', phase: 'settled', id: 'p1', denied: 'yes' })
    expect(e.denied).toBe(false)
  })
  test('pid must be an integer in 1..4194304', () => {
    expect(parseEvent({ ...base, pid: 4194305, kind: 'bye', reason: 'x' })).toBeNull()
    expect(parseEvent({ ...base, pid: 4194304, kind: 'bye', reason: 'x' })).not.toBeNull()
    expect(parseEvent({ ...base, pid: 1.5, kind: 'bye', reason: 'x' })).toBeNull()
  })
  test('epoch and seq must be non-negative safe integers', () => {
    expect(parseEvent({ ...base, seq: -1, kind: 'bye', reason: 'x' })).toBeNull()
    expect(parseEvent({ ...base, epoch: -1, kind: 'bye', reason: 'x' })).toBeNull()
    expect(parseEvent({ ...base, seq: 1.5, kind: 'bye', reason: 'x' })).toBeNull()
    expect(parseEvent({ ...base, epoch: 2 ** 60, kind: 'bye', reason: 'x' })).toBeNull()
  })
  test('a turn end keeps the absolute cost and drops a negative one', () => {
    expect((parseEvent({ ...base, kind: 'turn', phase: 'end', costAdded: 0.5, cost: 1.5 }) as any).cost).toBe(1.5)
    expect('cost' in (parseEvent({ ...base, kind: 'turn', phase: 'end', cost: -1 }) as any)).toBe(false)
  })
  test('a msg in is accepted with an optional agent id, any other phase is not', () => {
    expect(parseEvent({ ...base, kind: 'msg', phase: 'in', agentId: 'a1' })).toMatchObject({ kind: 'msg', phase: 'in', agentId: 'a1' })
    expect(parseEvent({ ...base, kind: 'msg', phase: 'in' })).toMatchObject({ kind: 'msg' })
    expect(parseEvent({ ...base, kind: 'msg', phase: 'out' })).toBeNull()
  })
  test('negative cost and context numbers are dropped', () => {
    const t: any = parseEvent({ ...base, kind: 'turn', phase: 'end', costAdded: -3 })
    expect('costAdded' in t).toBe(false)
    const s: any = parseEvent({ ...base, kind: 'step', ctxTokens: -1, ctxWindow: -2 })
    expect('ctxTokens' in s).toBe(false)
    expect('ctxWindow' in s).toBe(false)
    const h: any = parseEvent({ ...base, kind: 'hb', ctxTokens: -1, ctxWindow: -2, cost: -5 })
    expect([h.ctxTokens, h.ctxWindow, h.cost]).toEqual([0, 0, 0])
  })
  test('to is kept only for SendMessage', () => {
    const a: any = parseEvent({ ...base, kind: 'tool', phase: 'start', id: 't', tool: 'Bash', to: 'x' })
    expect('to' in a).toBe(false)
    const b: any = parseEvent({ ...base, kind: 'tool', phase: 'start', id: 't', tool: 'SendMessage', to: 'x' })
    expect(b.to).toBe('x')
  })
  test('truncation never leaves a lone surrogate', () => {
    const e: any = parseEvent({ ...base, kind: 'session', cwdName: '😀'.repeat(MAX_STR + 5) })
    expect(Array.from(e.cwdName).length).toBe(MAX_STR)
    expect(e.cwdName.isWellFormed()).toBe(true)
  })
  test('pending ids are cut by code point', () => {
    const e: any = parseEvent({ ...base, kind: 'hb', pendingPerms: ['😀'.repeat(MAX_STR + 5), ''] })
    expect(e.pendingPerms.length).toBe(1)
    expect(Array.from(e.pendingPerms[0]).length).toBe(MAX_STR)
    expect(e.pendingPerms[0].isWellFormed()).toBe(true)
  })
})

describe('v2 bodies', () => {
  test('a session event keeps its repo, cut to 60 code points', () => {
    expect(parseEvent({ ...base, kind: 'session', cwdName: 'app', repo: 'mono' })).toEqual({ ...base, kind: 'session', cwdName: 'app', repo: 'mono' })
    const e: any = parseEvent({ ...base, kind: 'session', cwdName: 'app', repo: 'r'.repeat(90) })
    expect(Array.from(e.repo).length).toBe(60)
  })
  test('an agent task needs an agent id and a text, cut to TASK_MAX', () => {
    expect(parseEvent({ ...base, kind: 'agent', phase: 'task', agentId: 'a1', text: 'reading the router' })).toEqual({ ...base, kind: 'agent', phase: 'task', agentId: 'a1', text: 'reading the router' })
    expect(parseEvent({ ...base, kind: 'agent', phase: 'task', agentId: 'a1' })).toBeNull()
    expect(parseEvent({ ...base, kind: 'agent', phase: 'task', text: 'x' })).toBeNull()
    const e: any = parseEvent({ ...base, kind: 'agent', phase: 'task', agentId: 'a1', text: 'y'.repeat(200) })
    expect(Array.from(e.text).length).toBe(TASK_MAX)
  })
  test('a heartbeat keeps the repo and the task of its agents', () => {
    const e: any = parseEvent({ ...base, kind: 'hb', agents: [{ agentId: 'a1', type: 'Explore', desc: 'find', task: 'reading' }], turnActive: false, pendingPerms: [], ctxTokens: 0, ctxWindow: 0, cost: 0, cwdName: 'app', model: '', repo: 'mono' })
    expect(e.repo).toBe('mono')
    expect(e.agents).toEqual([{ agentId: 'a1', type: 'Explore', desc: 'find', task: 'reading' }])
  })
})

describe('v3 bodies', () => {
  test('a tool end carries ok false only when it failed, a start or a true flag carries nothing', () => {
    expect(parseEvent({ ...base, kind: 'tool', phase: 'end', id: 't', tool: 'Bash', ok: false })).toEqual({ ...base, kind: 'tool', phase: 'end', id: 't', tool: 'Bash', ok: false })
    for (const ok of [true, 'no', 0, null, undefined]) expect('ok' in (parseEvent({ ...base, kind: 'tool', phase: 'end', id: 't', tool: 'Bash', ok }) as object)).toBe(false)
    expect('ok' in (parseEvent({ ...base, kind: 'tool', phase: 'start', id: 't', tool: 'Bash', ok: false }) as object)).toBe(false)
  })
})

describe('seats and islands', () => {
  test('16 seats in 4 islands of 4', () => {
    expect(SEATS).toBe(16)
    expect(ISLANDS).toBe(4)
    expect(ISLAND_SIZE).toBe(4)
    expect([0, 3, 4, 7, 8, 15].map(islandOf)).toEqual([0, 0, 1, 1, 2, 3])
  })
})

describe('v4 bodies', () => {
  const hb = { ...base, kind: 'hb', agents: [], turnActive: false, pendingPerms: [], ctxTokens: 0, ctxWindow: 0, cost: 0, cwdName: 'a', model: 'm' }
  test('quota limits keep the two plan windows, clamp pct to 0..100, accept resetsAt only as a safe integer', () => {
    const out = parseEvent({
      ...hb,
      limits: [
        { kind: 'five_hour', pct: 142, resetsAt: 1797769652192 },
        { kind: 'seven_day', pct: -3, resetsAt: -5 },
        { kind: 'monthly', pct: 10 },
        { kind: 'five_hour', pct: 5 },
        { kind: 'seven_day', pct: Number.NaN },
        null,
        'x',
      ],
    }) as { limits: unknown }
    expect(out.limits).toEqual([{ kind: 'five_hour', pct: 100, resetsAt: 1797769652192 }, { kind: 'seven_day', pct: 0 }])
  })
  test('no valid limit, no field', () => {
    expect('limits' in (parseEvent({ ...hb, limits: [{ kind: 'x', pct: 1 }] }) as object)).toBe(false)
    expect('limits' in (parseEvent(hb) as object)).toBe(false)
    expect('limits' in (parseEvent({ ...hb, limits: 'nope' }) as object)).toBe(false)
  })
  test('a fractional resetsAt is dropped, the window stays', () => {
    const out = parseEvent({ ...hb, limits: [{ kind: 'five_hour', pct: 10, resetsAt: 1.5 }] }) as { limits: object[] }
    expect(out).toMatchObject({ limits: [{ kind: 'five_hour', pct: 10 }] })
    expect(out.limits[0]).not.toHaveProperty('resetsAt')
  })
  test('resetsAt boundaries', () => {
    const at = (resetsAt: number) => (parseEvent({ ...hb, limits: [{ kind: 'five_hour', pct: 1, resetsAt }] }) as { limits: object[] }).limits[0]
    expect(at(0)).toHaveProperty('resetsAt', 0)
    expect(at(2 ** 53 - 1)).toHaveProperty('resetsAt', 2 ** 53 - 1)
    expect(at(2 ** 53)).not.toHaveProperty('resetsAt')
    expect(at(1e20)).not.toHaveProperty('resetsAt')
  })
  test('junk entries before the real windows do not hide them', () => {
    const junk = Array.from({ length: 12 }, () => ({ kind: 'x', pct: 1 }))
    const out = parseEvent({ ...hb, limits: [...junk, { kind: 'five_hour', pct: 20 }, { kind: 'seven_day', pct: 30 }] }) as { limits: unknown }
    expect(out.limits).toEqual([{ kind: 'five_hour', pct: 20 }, { kind: 'seven_day', pct: 30 }])
  })
})
