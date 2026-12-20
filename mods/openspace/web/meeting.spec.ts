import { describe, expect, test } from 'bun:test'

import { TABLES } from './layout'
import { destOf, inMeeting, pickTable } from './meeting'
import { MEETING_SEATS, SPOTS, STANDING, meetingSpot } from './spots'

const ag = [{ id: 'a', type: 'Explore', desc: '', startedAt: 0 }]
const s = (over: object = {}) => ({ status: 'working' as const, tool: 'Agent', agents: ag, ...over })

describe('inMeeting', () => {
  test('the main thread runs Agent (or Task) and at least one subagent is live', () => {
    expect(inMeeting(s())).toBe(true)
    expect(inMeeting(s({ tool: 'Task' }))).toBe(true)
  })
  test('no subagent, another tool, or a stale session: not a meeting (a background subagent never starts one)', () => {
    expect(inMeeting(s({ agents: [] }))).toBe(false)
    expect(inMeeting(s({ tool: 'Read' }))).toBe(false)
    expect(inMeeting(s({ tool: undefined }))).toBe(false)
    expect(inMeeting(s({ status: 'stale' }))).toBe(false)
  })
  test('a permission asked during the meeting keeps it', () => expect(inMeeting(s({ status: 'waiting_perm' }))).toBe(true))
})

describe('pickTable', () => {
  test('the lowest free table of the floor', () => {
    expect(pickTable(0, new Set())).toEqual({ table: 0, seated: true, floor: 0 })
    expect(pickTable(0, new Set([0]))).toEqual({ table: 1, seated: true, floor: 0 })
  })
  test('a repo floor has one table', () => {
    expect(pickTable(1, new Set())).toEqual({ table: 0, seated: true, floor: 1 })
    expect(pickTable(1, new Set([0]))).toEqual({ table: 0, seated: false, floor: 1 })
  })
  test('no free table: the meeting stands around table 0', () => expect(pickTable(0, new Set([0, 1]))).toEqual({ table: 0, seated: false, floor: 0 }))
})

describe('destOf', () => {
  test('the owner takes the head, the others the seats in order', () => {
    const slot = { table: 0, seated: true, floor: 0 }
    expect(destOf(slot, 0)).toEqual({ spot: meetingSpot(0, 0), at: (SPOTS[meetingSpot(0, 0)] as (typeof SPOTS)[number]).at })
    expect(destOf(slot, 3).spot).toBe(meetingSpot(0, 3))
    expect(destOf({ table: 1, seated: true, floor: 0 }, 5).spot).toBe(meetingSpot(1, 5))
  })
  test('more than six: the overflow stands around the table, on cells of its own', () => {
    const slot = { table: 0, seated: true, floor: 0 }
    const t = TABLES[0] as (typeof TABLES)[number]
    const d = destOf(slot, MEETING_SEATS)
    expect(d.spot).toBeNull()
    expect(d.at).toEqual({ gx: t.gx + (STANDING[0] as (typeof STANDING)[number]).dx, gy: t.gy + (STANDING[0] as (typeof STANDING)[number]).dy })
    expect(destOf(slot, MEETING_SEATS + 1).at).not.toEqual(d.at)
  })
  test('without a seated table everybody stands, the owner included', () => {
    const slot = { table: 0, seated: false, floor: 0 }
    expect(destOf(slot, 0).spot).toBeNull()
    expect(destOf(slot, 1).at).not.toEqual(destOf(slot, 0).at)
  })
})
