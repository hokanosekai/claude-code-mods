// Calendar and duration helpers. All calendar math goes through Local so tests control the zone.
export type Parts = { y: number; mo: number; d: number; h: number; mi: number; dow: number } // mo 1-12, dow 0=Sun
export interface Local {
  parts(ms: number): Parts // instant -> local wall clock
  instant(p: Omit<Parts, 'dow'>): number // local wall clock -> instant; a gap moves forward to the first valid minute
  offsetIso(ms: number): string // "+01:00"
}
export type Unit = 'day' | 'week' | 'month'
export type Duration = { n: number; unit: Unit }

const MIN = 60000
// Shared by the modules that count days: a day in ms, and how long a deleted reminder stays restorable.
export const DAY = 86400000
export const RESTORE_DAYS = 30
const pad = (n: number, w = 2) => String(n).padStart(w, '0')

const fmtOffset = (min: number): string => {
  const a = Math.abs(min)
  return `${min < 0 ? '-' : '+'}${pad(Math.floor(a / 60))}:${pad(a % 60)}`
}

export const systemLocal: Local = {
  parts(ms) {
    const t = new Date(ms)
    return { y: t.getFullYear(), mo: t.getMonth() + 1, d: t.getDate(), h: t.getHours(), mi: t.getMinutes(), dow: t.getDay() }
  },
  instant(p) {
    let t = new Date(p.y, p.mo - 1, p.d, p.h, p.mi).getTime()
    const q = new Date(t)
    if (q.getHours() === p.h && q.getMinutes() === p.mi) return t
    // Gap: Date lands at 03:30; walk back inside the new offset to its first minute (03:00), which is forward of the requested 02:30.
    const off = (x: number) => new Date(x).getTimezoneOffset()
    for (let i = 0; i < 180 && off(t - MIN) === off(t); i++) t -= MIN
    return t
  },
  offsetIso: (ms) => fmtOffset(-new Date(ms).getTimezoneOffset()),
}

const validDate = (y: number, mo: number, d: number) => {
  const t = new Date(Date.UTC(y, mo - 1, d))
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d
}

export function parseIso(s: string): number | null {
  const m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)(?::(\d\d)(?:\.\d+)?)?(Z|[+-]\d\d:\d\d)$/.exec(s)
  if (!m) return null
  const [y, mo, d, h, mi, sec] = [m[1], m[2], m[3], m[4], m[5], m[6] ?? '0'].map(Number) as [number, number, number, number, number, number]
  if (!validDate(y, mo, d) || h > 23 || mi > 59 || sec > 59) return null
  let off = 0
  if (m[7] !== 'Z') {
    const oh = Number(m[7]!.slice(1, 3))
    const om = Number(m[7]!.slice(4, 6))
    if (oh > 23 || om > 59) return null
    off = (oh * 60 + om) * (m[7]![0] === '-' ? -1 : 1)
  }
  return Date.UTC(y, mo - 1, d, h, mi, sec) - off * MIN
}

// Seconds are dropped on purpose (minute granularity).
export function toIso(ms: number, L: Local): string {
  const p = L.parts(ms)
  return `${pad(p.y, 4)}-${pad(p.mo)}-${pad(p.d)}T${pad(p.h)}:${pad(p.mi)}:00${L.offsetIso(ms)}`
}

export function parseDue(s: string, L: Local): number | null {
  const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(s)
  if (m) {
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
    return validDate(y, mo, d) ? L.instant({ y, mo, d, h: 9, mi: 0 }) : null
  }
  return parseIso(s)
}

export function parseDuration(s: string): Duration | null {
  const m = /^(?:P(\d+)([DWM])|(\d+)\s*(d|w|m|days?|weeks?|months?))$/i.exec(s.trim())
  if (!m) return null
  const n = Number(m[1] ?? m[3])
  const u = (m[2] ?? m[4]!)[0]!.toLowerCase()
  if (!(n >= 1 && n <= 999)) return null
  return { n, unit: u === 'd' ? 'day' : u === 'w' ? 'week' : 'month' }
}

export function durationIso(d: Duration): string {
  return `P${d.n}${d.unit === 'day' ? 'D' : d.unit === 'week' ? 'W' : 'M'}`
}

export function addDuration(ms: number, d: Duration, L: Local, anchorDay?: number): number {
  const p = L.parts(ms)
  if (d.unit === 'month') {
    const total = p.y * 12 + (p.mo - 1) + d.n
    const y = Math.floor(total / 12)
    const mo = (total % 12) + 1
    const last = new Date(Date.UTC(y, mo, 0)).getUTCDate()
    return L.instant({ y, mo, d: Math.min(anchorDay ?? p.d, last), h: p.h, mi: p.mi })
  }
  const days = d.n * (d.unit === 'week' ? 7 : 1)
  return L.instant({ y: p.y, mo: p.mo, d: p.d + days, h: p.h, mi: p.mi })
}

export function subDuration(ms: number, d: Duration, L: Local): number {
  const p = L.parts(ms)
  if (d.unit === 'month') {
    const total = p.y * 12 + (p.mo - 1) - d.n
    const y = Math.floor(total / 12)
    const mo = (((total % 12) + 12) % 12) + 1
    const last = new Date(Date.UTC(y, mo, 0)).getUTCDate()
    return L.instant({ y, mo, d: Math.min(p.d, last), h: p.h, mi: p.mi })
  }
  const days = d.n * (d.unit === 'week' ? 7 : 1)
  return L.instant({ y: p.y, mo: p.mo, d: p.d - days, h: p.h, mi: p.mi })
}

export function parseRelative(s: string, now: number, L: Local): number | null {
  if (!s.startsWith('+')) return null
  if (/^\+0+\s*(?:d|w|m|days?|weeks?|months?)$/i.test(s)) return now // "+0d": now, only for dates (parseDuration still rejects 0)
  const d = parseDuration(s.slice(1))
  return d ? addDuration(now, d, L) : null
}

export function parseWhen(s: string, now: number, L: Local): number | null {
  const w = s.trim().toLowerCase()
  if (w === 'today') return now
  if (w === 'tomorrow') return addDuration(now, { n: 1, unit: 'day' }, L)
  return parseRelative(s, now, L) ?? parseDue(s, L)
}

export function dayKey(ms: number, L: Local): string {
  const p = L.parts(ms)
  return `${pad(p.y, 4)}-${pad(p.mo)}-${pad(p.d)}`
}

export function daysBetween(aKey: string, bKey: string): number {
  const t = (k: string) => {
    const [y, m, d] = k.split('-').map(Number) as [number, number, number]
    return Date.UTC(y, m - 1, d)
  }
  return Math.round((t(bKey) - t(aKey)) / DAY)
}
