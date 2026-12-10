import { describe, expect, test } from 'claude-code/testing'

import { addDuration, dayKey, daysBetween, durationIso, parseDuration, parseDue, parseIso, parseRelative, parseWhen, subDuration, systemLocal, toIso } from '../hooks/time'
import { dstLocal, fixedLocal } from './locals'

const utc = (y: number, mo: number, d: number, h = 0, mi = 0) => Date.UTC(y, mo - 1, d, h, mi)
const at = (iso: string) => parseIso(iso) as number

describe('parseIso / toIso', () => {
  test('rejects out-of-range clock and offset fields', () => {
    expect(parseIso('2027-01-01T24:00:00Z')).toBeNull()
    expect(parseIso('2027-01-01T09:00:00+24:00')).toBeNull()
    expect(parseIso('2027-01-01T09:00:60Z')).toBeNull()
    expect(parseIso('2027-01-01T09:00:00+00:60')).toBeNull()
    expect(parseIso('2027-01-01T09:60:00Z')).toBeNull()
  })
  test('requires an offset or Z', () => {
    expect(parseIso('2027-06-09T09:00')).toBeNull()
    expect(parseIso('2027-06-09T09:00:00+02:00')).toBe(utc(2027, 6, 9, 7))
    expect(parseIso('2027-06-09T07:00:00Z')).toBe(utc(2027, 6, 9, 7))
    expect(parseIso('2027-02-30T07:00:00Z')).toBeNull()
    expect(parseIso('nope')).toBeNull()
  })
  test('toIso format is exact', () => {
    expect(toIso(utc(2027, 6, 9, 7), dstLocal)).toBe('2027-06-09T09:00:00+02:00')
    expect(toIso(utc(2027, 1, 9, 8), dstLocal)).toBe('2027-01-09T09:00:00+01:00')
  })
  test('half-hour negative offset', () => {
    const L = fixedLocal(-210)
    const ms = utc(2027, 3, 1, 12, 0)
    expect(L.offsetIso(ms)).toBe('-03:30')
    expect(toIso(ms, L)).toBe('2027-03-01T08:30:00-03:30')
    expect(parseIso(toIso(ms, L))).toBe(ms)
  })
  test('fixedLocal round-trip', () => {
    const L = fixedLocal(-90)
    const ms = utc(2027, 3, 1, 12, 34)
    expect(toIso(ms, L)).toBe('2027-03-01T11:04:00-01:30')
    expect(parseIso(toIso(ms, L))).toBe(ms)
    expect(L.parts(ms)).toEqual({ y: 2027, mo: 3, d: 1, h: 11, mi: 4, dow: 1 })
    expect(L.instant({ y: 2027, mo: 3, d: 1, h: 11, mi: 4 })).toBe(ms)
  })
})

describe('parseDue / parseWhen', () => {
  test('date-only is 09:00 local', () => {
    expect(parseDue('2027-06-09', fixedLocal(120))).toBe(at('2027-06-09T09:00:00+02:00'))
    expect(parseDue('2027-02-31', fixedLocal(120))).toBeNull()
  })
  test('no offset is null', () => {
    expect(parseDue('2027-06-09T09:00', fixedLocal(120))).toBeNull()
  })
  test('parseWhen: relative first, then due', () => {
    const now = at('2026-12-09T21:00:00+01:00')
    expect(parseWhen('+3d', now, dstLocal)).toBe(at('2026-12-12T21:00:00+01:00'))
    expect(parseWhen('2027-06-09', now, dstLocal)).toBe(at('2027-06-09T09:00:00+02:00'))
    expect(parseWhen('garbage', now, dstLocal)).toBeNull()
  })
  test('+0d, +0w, +0m and today mean now, tomorrow is +1d', () => {
    const now = at('2026-12-09T21:00:00+01:00')
    for (const s of ['+0d', '+0w', '+0m', '+00d', 'today', 'Today', ' today ']) expect(parseWhen(s, now, dstLocal)).toBe(now)
    expect(parseWhen('tomorrow', now, dstLocal)).toBe(at('2026-12-10T21:00:00+01:00'))
    expect(parseWhen('+0x', now, dstLocal)).toBeNull()
    expect(parseWhen('+d', now, dstLocal)).toBeNull()
  })
  test('parseDuration still rejects 0', () => {
    for (const s of ['0d', '0w', '0m', 'P0D']) expect(parseDuration(s)).toBeNull()
  })
})

describe('durations', () => {
  test('parseDuration', () => {
    expect(parseDuration('1m')).toEqual({ n: 1, unit: 'month' })
    expect(parseDuration('P7D')).toEqual({ n: 7, unit: 'day' })
    expect(parseDuration('P2W')).toEqual({ n: 2, unit: 'week' })
    expect(parseDuration('P1M')).toEqual({ n: 1, unit: 'month' })
    expect(parseDuration('2w')).toEqual({ n: 2, unit: 'week' })
    expect(parseDuration('1 day')).toEqual({ n: 1, unit: 'day' })
    expect(parseDuration('3 weeks')).toEqual({ n: 3, unit: 'week' })
    expect(parseDuration('1 month')).toEqual({ n: 1, unit: 'month' })
    expect(parseDuration('5min')).toBeNull()
    expect(parseDuration('0d')).toBeNull()
    expect(parseDuration('1000d')).toBeNull()
  })
  test('durationIso', () => {
    expect(durationIso({ n: 7, unit: 'day' })).toBe('P7D')
    expect(durationIso({ n: 2, unit: 'week' })).toBe('P2W')
    expect(durationIso({ n: 1, unit: 'month' })).toBe('P1M')
  })
})

describe('addDuration / subDuration', () => {
  const month = { n: 1, unit: 'month' as const }
  test('month clamps to the last day, anchor restores it', () => {
    const feb = addDuration(at('2027-01-31T09:00:00+01:00'), month, dstLocal, 31)
    expect(feb).toBe(at('2027-02-28T09:00:00+01:00'))
    expect(addDuration(feb, month, dstLocal, 31)).toBe(at('2027-03-31T09:00:00+02:00'))
  })
  test('no anchor: start day is used', () => {
    expect(addDuration(at('2027-01-31T09:00:00+01:00'), month, dstLocal)).toBe(at('2027-02-28T09:00:00+01:00'))
  })
  test('day keeps the wall clock across the spring change', () => {
    expect(addDuration(at('2027-03-28T01:30:00+01:00'), { n: 1, unit: 'day' }, dstLocal)).toBe(
      at('2027-03-29T01:30:00+02:00'),
    )
    expect(addDuration(at('2027-03-27T09:00:00+01:00'), { n: 1, unit: 'week' }, dstLocal)).toBe(
      at('2027-04-03T09:00:00+02:00'),
    )
  })
  test('12 months from a leap day', () => {
    expect(addDuration(at('2028-02-29T09:00:00+01:00'), { n: 12, unit: 'month' }, dstLocal, 29)).toBe(
      at('2029-02-28T09:00:00+01:00'),
    )
  })
  test('month rollover across the year end', () => {
    expect(addDuration(at('2026-12-31T09:00:00+01:00'), month, dstLocal)).toBe(at('2027-01-31T09:00:00+01:00'))
    expect(subDuration(at('2027-01-31T09:00:00+01:00'), month, dstLocal)).toBe(at('2026-12-31T09:00:00+01:00'))
    expect(subDuration(at('2027-03-31T09:00:00+02:00'), month, dstLocal)).toBe(at('2027-02-28T09:00:00+01:00'))
    expect(subDuration(at('2027-01-31T09:00:00+01:00'), { n: 2, unit: 'month' }, dstLocal)).toBe(
      at('2026-11-30T09:00:00+01:00'),
    )
  })
  test('subDuration', () => {
    expect(subDuration(at('2027-03-29T09:00:00+02:00'), { n: 2, unit: 'day' }, dstLocal)).toBe(
      at('2027-03-27T09:00:00+01:00'),
    )
    expect(subDuration(at('2027-03-31T09:00:00+02:00'), month, dstLocal)).toBe(at('2027-02-28T09:00:00+01:00'))
  })
})

describe('dstLocal', () => {
  test('gap moves forward to the first valid minute', () => {
    const ms = dstLocal.instant({ y: 2027, mo: 3, d: 28, h: 2, mi: 30 })
    expect(ms).toBe(at('2027-03-28T03:00:00+02:00'))
    expect(toIso(ms, dstLocal)).toBe('2027-03-28T03:00:00+02:00')
  })
  test('fold picks the earlier instant', () => {
    const ms = dstLocal.instant({ y: 2027, mo: 10, d: 31, h: 2, mi: 30 })
    expect(ms).toBe(at('2027-10-31T02:30:00+02:00'))
  })
  test('transitions at 01:00 UTC', () => {
    expect(dstLocal.offsetIso(utc(2027, 3, 28, 0, 59))).toBe('+01:00')
    expect(dstLocal.offsetIso(utc(2027, 3, 28, 1, 0))).toBe('+02:00')
    expect(dstLocal.offsetIso(utc(2027, 10, 31, 0, 59))).toBe('+02:00')
    expect(dstLocal.offsetIso(utc(2027, 10, 31, 1, 0))).toBe('+01:00')
  })
  // The framework has no skip: find this machine's March gap day, and say so in the name when there is none.
  const gapDay = Array.from({ length: 31 }, (_, i) => i + 1).find((d) => new Date(2027, 2, d, 2, 30).getHours() !== 2)
  test(gapDay ? 'systemLocal gap lands on 03:00' : 'systemLocal gap (no gap on this machine)', () => {
    if (!gapDay) return
    const p = systemLocal.parts(systemLocal.instant({ y: 2027, mo: 3, d: gapDay, h: 2, mi: 30 }))
    expect([p.h, p.mi]).toEqual([3, 0])
  })
  test('parts has the weekday', () => {
    expect(dstLocal.parts(utc(2026, 12, 9, 12))).toEqual({ y: 2026, mo: 12, d: 9, h: 13, mi: 0, dow: 3 })
  })
})

describe('parseRelative / dayKey / daysBetween', () => {
  test('+6m from 9 Dec 21:00 lands on 9 Jun 21:00 summer time', () => {
    const now = at('2026-12-09T21:00:00+01:00')
    expect(parseRelative('+6m', now, dstLocal)).toBe(at('2027-06-09T21:00:00+02:00'))
    expect(parseRelative('+2w', now, dstLocal)).toBe(at('2026-12-23T21:00:00+01:00'))
    expect(parseRelative('6m', now, dstLocal)).toBeNull()
    expect(parseRelative('+0d', now, dstLocal)).toBe(now)
  })
  test('dayKey is local', () => {
    expect(dayKey(utc(2026, 12, 9, 23, 30), dstLocal)).toBe('2026-12-10')
    expect(dayKey(utc(2026, 12, 9, 12), dstLocal)).toBe('2026-12-09')
  })
  test('daysBetween', () => {
    expect(daysBetween('2026-12-09', '2026-12-12')).toBe(3)
    expect(daysBetween('2027-03-01', '2027-02-27')).toBe(-2)
  })
})
