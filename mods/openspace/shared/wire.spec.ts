import { describe, expect, test } from 'bun:test'

import { MAX_STR, parseEvent } from './wire'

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
})
