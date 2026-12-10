import { describe, expect, test } from 'claude-code/testing'

import type { Reminder } from '../hooks/model'
import { markDone, nextOccurrence, snooze, update } from '../hooks/recur'
import { parseIso, toIso } from '../hooks/time'
import { dstLocal } from './locals'

const L = dstLocal
const at = (iso: string) => parseIso(iso) as number
const NOW = at('2026-12-09T21:00:00+01:00')
const rem = (o: Partial<Reminder> = {}): Reminder => ({
  id: 'rabcd',
  title: 't',
  due: '2026-09-01T09:00:00+02:00',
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

describe('recur', () => {
  test('monthly, 3 periods late: jumps to the first future occurrence', () => {
    const r = rem({ repeat: { every: '1 month', anchorDay: 1 } })
    const d = markDone(r, NOW, 'user', L)
    expect(d.due).toBe('2027-01-01T09:00:00+01:00')
    expect(d.history).toEqual([{ done: toIso(NOW, L), by: 'user' }])
    expect(d.done).toBeNull()
  })
  test('monthly done early consumes the current occurrence', () => {
    const r = rem({ due: '2027-01-01T09:00:00+01:00', repeat: { every: '1 month', anchorDay: 1 } })
    expect(markDone(r, NOW, 'claude', L).due).toBe('2027-02-01T09:00:00+01:00')
  })
  test('month end clamps and comes back to anchorDay', () => {
    const r = rem({ due: '2027-01-31T09:00:00+01:00', repeat: { every: '1 month', anchorDay: 31 } })
    expect(toIso(nextOccurrence(r, at('2027-01-31T10:00:00+01:00'), L)!, L)).toBe('2027-02-28T09:00:00+01:00')
    expect(toIso(nextOccurrence(r, at('2027-02-28T10:00:00+01:00'), L)!, L)).toBe('2027-03-31T09:00:00+02:00')
  })
  test('weekly snoozed: snooze cleared, next weekly after now', () => {
    const r = rem({ due: '2026-12-02T09:00:00+01:00', repeat: { every: '1 week' }, snoozedUntil: '2026-12-12T09:00:00+01:00' })
    const d = markDone(r, NOW, 'user', L)
    expect(d.snoozedUntil).toBeNull()
    expect(d.due).toBe('2026-12-16T09:00:00+01:00')
  })
  test('one-shot done keeps due', () => {
    const d = markDone(rem(), NOW, 'user', L)
    expect(d.done).toBe(toIso(NOW, L))
    expect(d.due).toBe('2026-09-01T09:00:00+02:00')
    expect(d.history).toEqual([])
  })
  test('daily 02:30 does not drift after a DST gap, and is fast over years', () => {
    const r = rem({ due: '2027-03-27T02:30:00+01:00', repeat: { every: '1 day' } })
    expect(toIso(nextOccurrence(r, at('2027-03-28T05:00:00+02:00'), L)!, L)).toBe('2027-03-29T02:30:00+02:00')
    expect(toIso(nextOccurrence(r, at('2031-03-01T00:00:00+01:00'), L)!, L)).toBe('2031-03-01T02:30:00+01:00')
  })
  test('cron and one-shot', () => {
    expect(toIso(nextOccurrence(rem({ repeat: { cron: '0 9 * * *' } }), NOW, L)!, L)).toBe('2026-12-10T09:00:00+01:00')
    expect(nextOccurrence(rem(), NOW, L)).toBeNull()
  })
  test('long lateness lands on the exact occurrence', () => {
    const occ = (r: Partial<Reminder>, after: string) => toIso(nextOccurrence(rem(r), at(after), L)!, L)
    const m = { due: '2026-01-01T09:00:00+01:00', repeat: { every: '1 month', anchorDay: 1 } }
    expect(occ(m, '2028-01-01T00:00:00+01:00')).toBe('2028-01-01T09:00:00+01:00')
    expect(markDone(rem(m), at('2028-01-01T00:00:00+01:00'), 'user', L).due).toBe('2028-01-01T09:00:00+01:00')
    expect(occ({ ...m, repeat: { every: '2 month', anchorDay: 1 } }, '2031-01-01T00:00:00+01:00')).toBe('2031-01-01T09:00:00+01:00')
    expect(occ({ due: '2026-01-05T09:00:00+01:00', repeat: { every: '1 week' } }, '2028-12-31T12:00:00+01:00')).toBe('2029-01-01T09:00:00+01:00')
    expect(occ({ due: '2026-01-01T09:00:00+01:00', repeat: { every: '1 day' } }, '2030-01-01T10:00:00+01:00')).toBe('2030-01-02T09:00:00+01:00')
  })
  test('markDone on a clamped monthly returns to anchorDay', () => {
    const r = rem({ due: '2027-02-28T09:00:00+01:00', repeat: { every: '1 month', anchorDay: 31 } })
    expect(markDone(r, at('2027-03-01T10:00:00+01:00'), 'user', L).due).toBe('2027-03-31T09:00:00+02:00')
  })
  test('cron never returns before due', () => {
    const r = rem({ due: '2026-12-09T10:30:00+01:00', repeat: { cron: '0 9 * * *' } })
    expect(toIso(nextOccurrence(r, at('2026-12-01T00:00:00+01:00'), L)!, L)).toBe('2026-12-10T09:00:00+01:00')
  })
  test('markDone with no further occurrence finishes the reminder', () => {
    const r = rem({ repeat: { cron: '0 0 30 2 *' } })
    const d = markDone(r, NOW, 'user', L)
    expect(d.done).toBe(toIso(NOW, L))
    expect(d.history).toEqual([])
    expect(d.due).toBe(r.due)
  })
  test('update: empty note removes it, due is stored in local offset', () => {
    const r = rem({ note: 'x' })
    expect('note' in (update(r, { note: ' <> ' }, L) as Reminder)).toBe(false)
    expect((update(r, { due: '2027-03-31T07:00:00+00:00' }, L) as Reminder).due).toBe('2027-03-31T09:00:00+02:00')
  })
  test('more lateness vectors', () => {
    const occ = (r: Partial<Reminder>, after: string) => toIso(nextOccurrence(rem(r), at(after), L)!, L)
    const a31 = { due: '2026-01-31T09:00:00+01:00', repeat: { every: '1 month', anchorDay: 31 } }
    expect(occ(a31, '2029-02-10T00:00:00+01:00')).toBe('2029-02-28T09:00:00+01:00')
    expect(occ(a31, '2028-02-10T00:00:00+01:00')).toBe('2028-02-29T09:00:00+01:00')
    expect(occ(a31, '2029-04-15T00:00:00+02:00')).toBe('2029-04-30T09:00:00+02:00')
    expect(occ({ due: '2026-01-15T09:00:00+01:00', repeat: { every: '3 month', anchorDay: 15 } }, '2031-06-01T00:00:00+02:00')).toBe('2031-07-15T09:00:00+02:00')
    expect(occ({ due: '2026-03-10T09:00:00+01:00', repeat: { every: '12 month', anchorDay: 10 } }, '2032-03-10T09:00:00+01:00')).toBe('2033-03-10T09:00:00+01:00')
    const w = { due: '2026-03-02T09:00:00+01:00', repeat: { every: '1 week' } }
    expect(occ(w, '2028-03-20T12:00:00+01:00')).toBe('2028-03-27T09:00:00+02:00')
    expect(occ(w, '2028-10-23T12:00:00+02:00')).toBe('2028-10-30T09:00:00+01:00')
  })
  test('update: a new due clears the snooze, other edits keep it', () => {
    const r = rem({ snoozedUntil: '2026-12-12T09:00:00+01:00' })
    expect((update(r, { due: '2026-12-20T09:00:00+01:00' }, L) as Reminder).snoozedUntil).toBeNull()
    expect((update(r, { title: 'z' }, L) as Reminder).snoozedUntil).toBe('2026-12-12T09:00:00+01:00')
  })
  test('snooze', () => {
    expect(snooze(rem(), at('2026-12-08T09:00:00+01:00'), NOW, L)).toEqual({ error: expect.any(String) })
    expect((snooze(rem(), at('2026-12-12T09:00:00+01:00'), NOW, L) as Reminder).snoozedUntil).toBe('2026-12-12T09:00:00+01:00')
  })
  test('update', () => {
    const r = rem({ repeat: { every: '1 month', anchorDay: 1 } })
    const u = update(r, { due: '2027-03-31T09:00:00+02:00' }, L) as Reminder
    expect(u.repeat).toEqual({ every: '1 month', anchorDay: 31 })
    const v = update(rem({ due: '2026-09-15T09:00:00+02:00' }), { repeat: { every: '2 month' } }, L) as Reminder
    expect(v.repeat).toEqual({ every: '2 month', anchorDay: 15 })
    expect((update(r, { repeat: { every: '1 week' } }, L) as Reminder).repeat).toEqual({ every: '1 week' })
    expect((update(r, { lead: '3d', title: ' <x> y ', project: '/a//b/' }, L) as Reminder)).toMatchObject({ lead: 'P3D', title: 'x y', project: '/a/b' })
    expect(update(r, { title: '<>' }, L)).toEqual({ error: expect.any(String) })
    expect(update(r, { due: 'nope' }, L)).toEqual({ error: expect.any(String) })
    expect(update(r, { lead: 'x' }, L)).toEqual({ error: expect.any(String) })
    expect(update(r, { project: 'rel' }, L)).toEqual({ error: expect.any(String) })
    expect(update(r, { repeat: { cron: 'bad' } }, L)).toEqual({ error: expect.any(String) })
  })
})
