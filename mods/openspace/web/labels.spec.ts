import { describe, expect, test } from 'bun:test'

import { labelVisible, pickHit, type LabelCtx, type Tag } from './labels'

const ses = (pid: number, status: Tag['status'] = 'idle'): Tag => ({ key: `session:${pid}`, kind: 'session', pid, status })
const agent = (pid: number, id = 'a', status: Tag['status'] = 'working'): Tag => ({ key: `agent:${pid}:${id}`, kind: 'agent', pid, status })
const ctx = (over: Partial<LabelCtx> = {}): LabelCtx => ({ selected: null, hover: null, alt: false, ...over })
const over = (t: Tag) => ({ key: t.key, kind: t.kind, pid: t.pid })

describe('labelVisible', () => {
  test('a plain session shows nothing', () => {
    expect(labelVisible(ses(1), ctx())).toBe(false)
    expect(labelVisible(agent(1), ctx())).toBe(false)
  })
  test('hover shows the tag of the avatar under the pointer and no other', () => {
    expect(labelVisible(ses(1), ctx({ hover: over(ses(1)) }))).toBe(true)
    expect(labelVisible(ses(2), ctx({ hover: over(ses(1)) }))).toBe(false)
  })
  test('the selected session shows, and its subagents with it', () => {
    expect(labelVisible(ses(1), ctx({ selected: 1 }))).toBe(true)
    expect(labelVisible(agent(1), ctx({ selected: 1 }))).toBe(true)
    expect(labelVisible(ses(2), ctx({ selected: 1 }))).toBe(false)
    expect(labelVisible(agent(2), ctx({ selected: 1 }))).toBe(false)
  })
  test('a session waiting for permission always shows, and its subagents (whose status is the session status)', () => {
    expect(labelVisible(ses(1, 'waiting_perm'), ctx())).toBe(true)
    expect(labelVisible(agent(1, 'a', 'waiting_perm'), ctx())).toBe(true)
    expect(labelVisible(ses(1, 'working'), ctx())).toBe(false)
  })
  test('Alt shows everything', () => {
    for (const t of [ses(1), agent(1), ses(2, 'stale')]) expect(labelVisible(t, ctx({ alt: true }))).toBe(true)
  })
  test('hovering a session shows its subagents, hovering one subagent shows that one (tag and bubble) and not its siblings', () => {
    expect(labelVisible(agent(1, 'a'), ctx({ hover: over(ses(1)) }))).toBe(true)
    expect(labelVisible(agent(2, 'a'), ctx({ hover: over(ses(1)) }))).toBe(false)
    expect(labelVisible(agent(1, 'a'), ctx({ hover: over(agent(1, 'a')) }))).toBe(true)
    expect(labelVisible(agent(1, 'b'), ctx({ hover: over(agent(1, 'a')) }))).toBe(false)
    expect(labelVisible(ses(1), ctx({ hover: over(agent(1, 'a')) }))).toBe(false)
  })
})

describe('pickHit', () => {
  const hits = [{ id: 'under', box: { x: 0, y: 0, w: 10, h: 10 } }, { id: 'over', box: { x: 5, y: 5, w: 10, h: 10 } }]
  test('the last drawn avatar wins, the edges are half open, nothing outside', () => {
    expect(pickHit(hits, 6, 6)?.id).toBe('over')
    expect(pickHit(hits, 1, 1)?.id).toBe('under')
    expect(pickHit(hits, 10, 10)?.id).toBe('over')
    expect(pickHit(hits, 15, 15)).toBeUndefined()
    expect(pickHit(hits, -1, 0)).toBeUndefined()
    expect(pickHit([], 1, 1)).toBeUndefined()
  })
})
