import { describe, expect, test } from 'claude-code/testing'

import type { Reminder } from '../hooks/model'
import { active, inScope, stateOf } from '../hooks/select'
import { parseIso } from '../hooks/time'
import { dstLocal } from './locals'

const L = dstLocal
const at = (iso: string) => parseIso(iso) as number
const NOW = at('2026-12-09T21:00:00+01:00')
const rem = (o: Partial<Reminder> = {}): Reminder => ({
  id: 'rabcd',
  title: 't',
  due: '2026-12-09T23:00:00+01:00',
  lead: null,
  repeat: null,
  project: null,
  snoozedUntil: null,
  created: '2026-01-01T09:00:00+01:00',
  createdBy: 'user',
  done: null,
  deleted: null,
  history: [],
  ...o,
})

describe('stateOf', () => {
  test('judged by local day', () => {
    expect(stateOf(rem(), NOW, L)).toEqual({ kind: 'due' })
    expect(stateOf(rem(), at('2026-12-09T07:00:00+01:00'), L)).toEqual({ kind: 'due' })
    expect(stateOf(rem({ due: '2026-12-06T09:00:00+01:00' }), NOW, L)).toEqual({ kind: 'overdue', days: 3 })
  })
  test('lead window, later', () => {
    const due = '2026-12-14T09:00:00+01:00'
    expect(stateOf(rem({ due, lead: 'P7D' }), NOW, L)).toEqual({ kind: 'upcoming', dueMs: at(due) })
    expect(stateOf(rem({ due: '2026-12-20T09:00:00+01:00' }), NOW, L)).toEqual({ kind: 'later' })
  })
  test('snoozed, then due from its day; lead ignored on the snooze date', () => {
    const r = rem({ due: '2026-12-14T09:00:00+01:00', lead: 'P7D', snoozedUntil: '2026-12-20T09:00:00+01:00' })
    expect(stateOf(r, NOW, L)).toEqual({ kind: 'snoozed', untilMs: at('2026-12-20T09:00:00+01:00') })
    expect(stateOf(r, at('2026-12-20T08:00:00+01:00'), L)).toEqual({ kind: 'due' })
    expect(stateOf(r, at('2026-12-22T08:00:00+01:00'), L)).toEqual({ kind: 'overdue', days: 2 })
  })
  test('a snooze earlier than due hides nothing: the reminder keeps its own date', () => {
    const far = rem({ due: '2026-12-30T09:00:00+01:00', snoozedUntil: '2026-12-10T09:00:00+01:00' })
    expect(stateOf(far, NOW, L).kind).toBe('later')
    const near = rem({ due: '2026-12-12T09:00:00+01:00', lead: 'P5D', snoozedUntil: '2026-12-10T09:00:00+01:00' })
    expect(stateOf(near, NOW, L).kind).toBe('upcoming')
    const late = rem({ due: '2026-12-01T09:00:00+01:00', snoozedUntil: '2026-12-08T09:00:00+01:00' })
    expect(stateOf(late, NOW, L)).toEqual({ kind: 'overdue', days: 1 }) // counted from the snooze day
    const later = rem({ due: '2026-12-01T09:00:00+01:00', snoozedUntil: '2026-12-15T09:00:00+01:00' })
    expect(stateOf(later, NOW, L).kind).toBe('snoozed')
  })
  test('done and deleted first', () => {
    expect(stateOf(rem({ done: '2026-12-01T09:00:00+01:00' }), NOW, L)).toEqual({ kind: 'done' })
    expect(stateOf(rem({ deleted: '2026-12-01T09:00:00+01:00', done: '2026-12-01T09:00:00+01:00' }), NOW, L)).toEqual({ kind: 'deleted' })
  })
})

describe('inScope / active', () => {
  test('inScope', () => {
    expect(inScope(rem({ project: '/a/infra' }), '/a/infra2')).toBe(false)
    expect(inScope(rem({ project: '/a/infra' }), '/a/infra/x')).toBe(true)
    expect(inScope(rem({ project: '/a/infra' }), '/a/infra')).toBe(true)
    expect(inScope(rem({ project: '/a/infra' }), null)).toBe(false)
    expect(inScope(rem(), null)).toBe(true)
    expect(inScope(rem({ project: '/' }), '/any/where')).toBe(true)
    expect(inScope(rem({ project: '/' }), null)).toBe(false)
  })
  test('active sorts overdue, due, upcoming and filters', () => {
    const f = {
      version: 1 as const,
      reminders: [
        rem({ id: 'r0001', due: '2026-12-12T09:00:00+01:00', lead: 'P7D' }),
        rem({ id: 'r0002' }),
        rem({ id: 'r0003', due: '2026-12-08T09:00:00+01:00' }),
        rem({ id: 'r0004', due: '2026-12-01T09:00:00+01:00' }),
        rem({ id: 'r0005', due: '2026-12-10T09:00:00+01:00', lead: 'P7D' }),
        rem({ id: 'r0006', due: '2026-12-01T09:00:00+01:00', project: '/other' }),
        rem({ id: 'r0007', due: '2026-12-01T09:00:00+01:00', done: '2026-12-02T09:00:00+01:00' }),
        rem({ id: 'r0008', due: '2027-01-01T09:00:00+01:00' }),
      ],
    }
    expect(active(f, NOW, '/work', L).map(x => x.r.id)).toEqual(['r0004', 'r0003', 'r0002', 'r0005', 'r0001'])
    expect(active(f, NOW, '/other/x', L).map(x => x.r.id)).toEqual(['r0004', 'r0006', 'r0003', 'r0002', 'r0005', 'r0001'])
  })
})
