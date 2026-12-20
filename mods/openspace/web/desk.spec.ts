import { describe, expect, test } from 'bun:test'

import { DESK_ITEMS, DESK_SLOTS, deskItems, mugColor, MUGS, screenMode } from './desk'
import { SEATS } from '../shared/wire'

describe('deskItems', () => {
  test('0 to 2 distinct known items, the same every time', () => {
    for (let seat = 0; seat < SEATS; seat++) {
      const a = deskItems(seat)
      expect(a).toEqual(deskItems(seat))
      expect(a.length).toBeLessThanOrEqual(2)
      expect(new Set(a).size).toBe(a.length)
      for (const it of a) expect(DESK_ITEMS).toContain(it)
    }
  })
  test('across the 16 desks every count and every item shows up', () => {
    const all = Array.from({ length: SEATS }, (_, i) => deskItems(i))
    expect(new Set(all.map((a) => a.length))).toEqual(new Set([0, 1, 2]))
    expect(new Set(all.flat())).toEqual(new Set(DESK_ITEMS))
  })
  test('a mug has one of the mug colours, stable per seat', () => {
    for (let seat = 0; seat < SEATS; seat++) expect(MUGS).toContain(mugColor(seat))
    expect(mugColor(3)).toBe(mugColor(3))
  })
})

describe('desk slots', () => {
  test('the floors of the five items never intersect, so any pair of one desk stays clear', () => {
    for (const a of DESK_ITEMS) for (const b of DESK_ITEMS) {
      if (a >= b) continue
      const p = DESK_SLOTS[a], q = DESK_SLOTS[b]
      const apart = p.gx + p.w <= q.gx || q.gx + q.w <= p.gx || p.gy + p.d <= q.gy || q.gy + q.d <= p.gy
      expect(apart).toBe(true)
    }
  })
})

describe('screenMode', () => {
  const m = (status: 'working' | 'idle' | 'waiting_perm' | 'stale', tool?: string) => screenMode({ status, ...(tool ? { tool } : {}) })
  test('code for edits, a terminal for shells, a page for web tools', () => {
    for (const t of ['Edit', 'Write', 'NotebookEdit', 'MultiEdit']) expect(m('working', t)).toBe('code')
    for (const t of ['Bash', 'BashOutput', 'PowerShell']) expect(m('working', t)).toBe('term')
    for (const t of ['WebFetch', 'WebSearch', 'mcp__claude-in-chrome__navigate']) expect(m('working', t)).toBe('web')
  })
  test('any other work, or thinking, scrolls', () => {
    for (const t of ['Read', 'Grep', 'TodoWrite', 'mcp__x__y', 'Task']) expect(m('working', t)).toBe('scroll')
    expect(m('working')).toBe('scroll')
  })
  test('idle and waiting for permission show the screensaver, a stale session and an empty desk are off', () => {
    expect(m('idle')).toBe('saver')
    expect(m('idle', 'Edit')).toBe('saver')
    expect(m('waiting_perm', 'Bash')).toBe('saver')
    expect(m('stale', 'Bash')).toBe('off')
    expect(screenMode(undefined)).toBe('off')
  })
  test('the screen reads the session tool only: a subagent tool on the view changes nothing', () => {
    const view = { status: 'working' as const, tool: undefined, agents: [{ id: 'a', type: 'Explore', desc: '', tool: 'Edit', startedAt: 0 }] }
    expect(screenMode(view)).toBe('scroll')
  })
})
