import { describe, expect, test } from 'claude-code/testing'

import { humanizeCron, nextCron, parseCron } from '../hooks/cron'
import { parseIso, toIso } from '../hooks/time'
import { dstLocal } from './locals'

const at = (iso: string) => parseIso(iso) as number
const next = (expr: string, after: string) => {
  const r = parseCron(expr)
  if ('error' in r) throw new Error(r.error)
  const ms = nextCron(r.cron, at(after), dstLocal)
  return ms === null ? null : toIso(ms, dstLocal)
}

describe('parseCron', () => {
  test('accepts valid expressions', () => {
    expect('cron' in parseCron('0 9 1 * *')).toBe(true)
    expect('cron' in parseCron('*/15 8-18/2 * jan,JUN mon-fri')).toBe(true)
    expect('cron' in parseCron('0 0 * * 7')).toBe(true)
  })
  test('field sets', () => {
    const r = parseCron('*/15 8-18/2 * jan,JUN mon-fri')
    if (!('cron' in r)) throw new Error(r.error)
    const a = (x: Set<number>) => [...x].sort((p, q) => p - q)
    expect(a(r.cron.min)).toEqual([0, 15, 30, 45])
    expect(a(r.cron.hour)).toEqual([8, 10, 12, 14, 16, 18])
    expect(a(r.cron.mon)).toEqual([1, 6])
    expect(a(r.cron.dow)).toEqual([1, 2, 3, 4, 5])
    const m = parseCron('0 0 * jan-mar/2 *')
    expect('cron' in m && [...m.cron.mon]).toEqual([1, 3])
    const w = parseCron('0 0 * * */2')
    expect('cron' in w && [...w.cron.dow].sort()).toEqual([0, 2, 4, 6])
  })
  test('surrounding whitespace is fine', () => {
    expect('cron' in parseCron('  0 9  1 * *  ')).toBe(true)
  })
  test('dow 7 is Sunday', () => {
    const r = parseCron('0 0 * * 7')
    expect('cron' in r && [...r.cron.dow]).toEqual([0])
  })
  test('rejects unsupported syntax', () => {
    const err = (s: string) => {
      const r = parseCron(s)
      return 'error' in r ? r.error : ''
    }
    expect(err('0 9 * * * *')).toContain('seconds')
    expect(err('@daily')).toContain('macros')
    expect(err('@reboot')).toContain('macros')
    expect(err('0 9 L * *')).toContain('invalid cron:')
    expect(err('0 9 15W * *')).toContain('invalid cron:')
    expect(err('0 9 * * 1#2')).toContain('invalid cron:')
    expect(err('0 9 ? * *')).toContain('invalid cron:')
    expect(err('61 9 * * *')).toContain('invalid cron:')
    expect(err('0 24 * * *')).toContain('invalid cron:')
    expect(err('0 9 0 * *')).toContain('invalid cron:')
    expect(err('0 9 * 13 *')).toContain('invalid cron:')
    expect(err('0 9 * * 8')).toContain('invalid cron:')
    expect(err('0 9 *')).toContain('invalid cron:')
    expect(err('*/0 9 * * *')).toContain('invalid cron:')
    expect(err('5-1 9 * * *')).toContain('invalid cron:')
    for (const bad of ['1,,2 * * * *', '1, * * * *', '1/2/3 * * * *', '1-2-3 * * * *', '-5 * * * *', '*/ * * * *', '0 0 * * fri-mon', '', '@daily x x x x x'])
      expect(err(bad)).toContain('invalid cron:')
    expect(err('@daily x x x x x')).toContain('macros')
  })
})

describe('nextCron', () => {
  test('first of next month', () => {
    expect(next('0 9 1 * *', '2026-12-09T21:00:00+01:00')).toBe('2027-01-01T09:00:00+01:00')
  })
  test('strictly after', () => {
    expect(next('0 9 * * *', '2026-12-10T09:00:00+01:00')).toBe('2026-12-11T09:00:00+01:00')
    expect(next('0 9 * * *', '2026-12-10T08:59:00+01:00')).toBe('2026-12-10T09:00:00+01:00')
  })
  test('DST gap day is skipped', () => {
    expect(next('30 2 * * *', '2027-03-27T03:00:00+01:00')).toBe('2027-03-29T02:30:00+02:00')
  })
  test('DST fold fires once, at the first instant', () => {
    expect(next('30 2 * * *', '2027-10-30T12:00:00+02:00')).toBe('2027-10-31T02:30:00+02:00')
    expect(next('30 2 * * *', '2027-10-31T02:30:00+02:00')).toBe('2027-11-01T02:30:00+01:00')
  })
  test('fold: later same-day wall time not re-fired', () => {
    expect(next('30 2 * * *', '2027-10-31T02:10:00+01:00')).toBe('2027-11-01T02:30:00+01:00')
  })
  test('gap day drops the times that do not exist and keeps the others', () => {
    expect(next('30 1,2 * * *', '2027-03-28T00:00:00+01:00')).toBe('2027-03-28T01:30:00+01:00')
    expect(next('30 1,2 * * *', '2027-03-28T01:30:00+01:00')).toBe('2027-03-29T01:30:00+02:00')
  })
  test('dom and dow OR, month still restricts', () => {
    expect(next('0 0 29 2 1', '2027-03-01T00:00:00+01:00')).toBe('2028-02-07T00:00:00+01:00')
  })
  test('uppercase day name', () => {
    expect(next('0 9 * * MON', '2026-12-09T21:00:00+01:00')).toBe('2026-12-14T09:00:00+01:00')
  })
  test('leap day', () => {
    expect(next('0 9 29 2 *', '2027-03-01T00:00:00+01:00')).toBe('2028-02-29T09:00:00+01:00')
  })
  test('dom and dow both restricted: OR', () => {
    expect(next('0 9 13 * 5', '2027-01-01T00:00:00+01:00')).toBe('2027-01-01T09:00:00+01:00')
  })
  test('dow only', () => {
    expect(next('0 9 * * mon', '2026-12-09T21:00:00+01:00')).toBe('2026-12-14T09:00:00+01:00')
  })
  test('minute steps', () => {
    expect(next('*/15 * * * *', '2026-12-09T21:50:00+01:00')).toBe('2026-12-09T22:00:00+01:00')
  })
  test('never matches within 5 years', () => {
    expect(next('0 9 31 2 *', '2026-12-09T21:00:00+01:00')).toBeNull()
  })
})

describe('humanizeCron', () => {
  test('known shapes', () => {
    expect(humanizeCron('0 9 * * *')).toBe('daily, 09:00')
    expect(humanizeCron('0 9 * * 1')).toBe('every Monday, 09:00')
    expect(humanizeCron('0 9 * * sun')).toBe('every Sunday, 09:00')
    expect(humanizeCron('0 9 * * 7')).toBe('every Sunday, 09:00')
    expect(humanizeCron('30 18 * * 1-5')).toBe('weekdays, 18:30')
    expect(humanizeCron('0 9 1 * *')).toBe('1st of month, 09:00')
    expect(humanizeCron('0 9 2 * *')).toBe('2nd of month, 09:00')
    expect(humanizeCron('0 9 3 * *')).toBe('3rd of month, 09:00')
    expect(humanizeCron('0 9 4 * *')).toBe('4th of month, 09:00')
    expect(humanizeCron('0 9 11 * *')).toBe('11th of month, 09:00')
    expect(humanizeCron('0 9 12 * *')).toBe('12th of month, 09:00')
    expect(humanizeCron('0 9 13 * *')).toBe('13th of month, 09:00')
    expect(humanizeCron('0 9 21 * *')).toBe('21st of month, 09:00')
    expect(humanizeCron('0 9 22 * *')).toBe('22nd of month, 09:00')
    expect(humanizeCron('0 9 23 * *')).toBe('23rd of month, 09:00')
    expect(humanizeCron('0 9 31 * *')).toBe('31st of month, 09:00')
    expect(humanizeCron('0 9 1 6 *')).toBe('every 1 Jun, 09:00')
    expect(humanizeCron('0 9 1 jun *')).toBe('every 1 Jun, 09:00')
  })
  test('null otherwise', () => {
    expect(humanizeCron('0 9 1,15 * *')).toBeNull()
    expect(humanizeCron('*/5 * * * *')).toBeNull()
    expect(humanizeCron('0 9 * * 1,3')).toBeNull()
    expect(humanizeCron('0 9 1 * 1')).toBeNull()
    expect(humanizeCron('garbage')).toBeNull()
    expect(humanizeCron('0 9 * * mon-fri')).toBeNull()
    expect(humanizeCron('0 9 * 6 *')).toBeNull()
    expect(humanizeCron('0 9 1 6,7 *')).toBeNull()
  })
})
