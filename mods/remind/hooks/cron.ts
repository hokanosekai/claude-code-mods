// 5-field cron (Vixie semantics) evaluated on the local wall clock through Local.
import type { Local } from './time'

export type Cron = {
  min: Set<number>
  hour: Set<number>
  dom: Set<number>
  mon: Set<number>
  dow: Set<number>
  domStar: boolean
  dowStar: boolean
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
const MIN = 60000

type Spec = { name: string; lo: number; hi: number; names?: string[]; nameBase?: number }
const SPECS: Spec[] = [
  { name: 'minute', lo: 0, hi: 59 },
  { name: 'hour', lo: 0, hi: 23 },
  { name: 'day of month', lo: 1, hi: 31 },
  { name: 'month', lo: 1, hi: 12, names: MONTHS, nameBase: 1 },
  { name: 'day of week', lo: 0, hi: 7, names: DAYS, nameBase: 0 },
]

const fail = (msg: string) => ({ error: `invalid cron: ${msg}` })

function value(tok: string, sp: Spec): number | string {
  if (/^\d+$/.test(tok)) {
    const n = Number(tok)
    return n >= sp.lo && n <= sp.hi ? n : `${sp.name} value ${tok} out of range ${sp.lo}-${sp.hi}`
  }
  const i = sp.names ? sp.names.indexOf(tok.toLowerCase()) : -1
  if (i >= 0) return i + (sp.nameBase ?? 0)
  return `unsupported ${sp.name} value "${tok}"`
}

function field(text: string, sp: Spec): Set<number> | string {
  const out = new Set<number>()
  for (const part of text.split(',')) {
    const [range, step, extra] = part.split('/')
    if (extra !== undefined || range === undefined || range === '') return `bad ${sp.name} field "${text}"`
    let n = 1
    if (step !== undefined) {
      if (!/^\d+$/.test(step) || Number(step) < 1) return `bad step "${step}" in ${sp.name}`
      n = Number(step)
    }
    let a: number
    let b: number
    if (range === '*') {
      a = sp.lo
      b = sp.name === 'day of week' ? 6 : sp.hi
    } else {
      const [x, y, more] = range.split('-')
      if (more !== undefined || x === undefined) return `bad ${sp.name} field "${text}"`
      const va = value(x, sp)
      if (typeof va === 'string') return va
      a = va
      if (y !== undefined) {
        const vb = value(y, sp)
        if (typeof vb === 'string') return vb
        b = vb
      } else b = step !== undefined ? (sp.name === 'day of week' ? 6 : sp.hi) : a
      if (a > b) return `${sp.name} range ${range} is reversed`
    }
    for (let v = a; v <= b; v += n) out.add(sp.name === 'day of week' && v === 7 ? 0 : v)
  }
  return out
}

export function parseCron(s: string): { cron: Cron } | { error: string } {
  const text = s.trim()
  if (text.startsWith('@')) return fail('macros not supported')
  const f = text.split(/\s+/)
  if (f.length === 6) return fail('seconds field not supported')
  if (f.length !== 5) return fail(`expected 5 fields, got ${f.length}`)
  const sets: Set<number>[] = []
  for (let i = 0; i < 5; i++) {
    const r = field(f[i]!, SPECS[i]!)
    if (typeof r === 'string') return fail(r)
    sets.push(r)
  }
  return {
    cron: {
      min: sets[0]!,
      hour: sets[1]!,
      dom: sets[2]!,
      mon: sets[3]!,
      dow: sets[4]!,
      domStar: f[2]!.startsWith('*'),
      dowStar: f[4]!.startsWith('*'),
    },
  }
}

const asc = (s: Set<number>) => [...s].sort((a, b) => a - b)

export function nextCron(c: Cron, afterMs: number, L: Local): number | null {
  const start = Math.floor(afterMs / MIN) * MIN + MIN
  const hours = asc(c.hour)
  const mins = asc(c.min)
  const p0 = L.parts(start)
  for (let i = 0; i < 366 * 5 + 2; i++) {
    const t = new Date(Date.UTC(p0.y, p0.mo - 1, p0.d + i))
    const mo = t.getUTCMonth() + 1
    if (!c.mon.has(mo)) continue
    const d = t.getUTCDate()
    const domOk = c.dom.has(d)
    const dowOk = c.dow.has(t.getUTCDay())
    const dayOk = c.domStar && c.dowStar ? true : c.domStar ? dowOk : c.dowStar ? domOk : domOk || dowOk
    if (!dayOk) continue
    const y = t.getUTCFullYear()
    for (const h of hours) {
      for (const mi of mins) {
        const ms = L.instant({ y, mo, d, h, mi })
        const q = L.parts(ms)
        if (q.h !== h || q.mi !== mi) continue // inside a DST gap: this wall time does not exist
        if (ms >= start) return ms
      }
    }
  }
  return null
}

const ord = (n: number) => {
  const r = n % 100
  if (r >= 11 && r <= 13) return `${n}th`
  return `${n}${({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th'}`
}
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MON_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

export function humanizeCron(s: string): string | null {
  if ('error' in parseCron(s)) return null
  const [m, h, dom, mon, dow] = s.trim().split(/\s+/) as [string, string, string, string, string]
  if (!/^\d+$/.test(m) || !/^\d+$/.test(h)) return null
  const time = `${h.padStart(2, '0')}:${m.padStart(2, '0')}`
  if (dom === '*' && mon === '*') {
    if (dow === '*') return `daily, ${time}`
    if (dow === '1-5') return `weekdays, ${time}`
    const v = value(dow, SPECS[4]!)
    if (typeof v === 'number') return `every ${DAY_NAMES[v % 7]}, ${time}`
    return null
  }
  if (dow !== '*' || !/^\d+$/.test(dom)) return null
  if (mon === '*') return `${ord(Number(dom))} of month, ${time}`
  const v = value(mon, SPECS[3]!)
  return typeof v === 'number' ? `every ${Number(dom)} ${MON_NAMES[v - 1]}, ${time}` : null
}
