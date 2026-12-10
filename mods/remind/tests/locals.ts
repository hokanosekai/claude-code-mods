// Test zones: a fixed offset and Europe/Paris rules as pure UTC arithmetic, so no test depends on the machine zone.
import type { Local, Parts } from '../hooks/time'

const MIN = 60000
const pad = (n: number, w = 2) => String(n).padStart(w, '0')

const fmtOffset = (min: number): string => {
  const a = Math.abs(min)
  return `${min < 0 ? '-' : '+'}${pad(Math.floor(a / 60))}:${pad(a % 60)}`
}

// Wall clock read out of a UTC-shifted instant.
const utcParts = (ms: number): Parts => {
  const t = new Date(ms)
  return {
    y: t.getUTCFullYear(),
    mo: t.getUTCMonth() + 1,
    d: t.getUTCDate(),
    h: t.getUTCHours(),
    mi: t.getUTCMinutes(),
    dow: t.getUTCDay(),
  }
}
const wallMs = (p: Omit<Parts, 'dow'>) => Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi)

export const fixedLocal = (offsetMin: number): Local => ({
  parts: (ms) => utcParts(ms + offsetMin * MIN),
  instant: (p) => wallMs(p) - offsetMin * MIN,
  offsetIso: () => fmtOffset(offsetMin),
})

// Europe/Paris rules, pure UTC arithmetic: summer from the last Sunday of March 01:00 UTC to the last Sunday of October 01:00 UTC.
const lastSunday = (y: number, month0: number) => {
  const last = new Date(Date.UTC(y, month0 + 1, 0))
  return Date.UTC(y, month0, last.getUTCDate() - last.getUTCDay(), 1)
}
const dstOffset = (ms: number): number => {
  const y = new Date(ms).getUTCFullYear()
  return ms >= lastSunday(y, 2) && ms < lastSunday(y, 9) ? 120 : 60
}

export const dstLocal: Local = {
  parts: (ms) => utcParts(ms + dstOffset(ms) * MIN),
  instant(p) {
    const w = wallMs(p)
    const summer = w - 120 * MIN
    if (dstOffset(summer) === 120) return summer // earlier instant first (also the fold)
    const std = w - 60 * MIN
    if (dstOffset(std) === 60) return std
    return lastSunday(new Date(w).getUTCFullYear(), 2) // gap: the change itself, first valid minute
  },
  offsetIso: (ms) => fmtOffset(dstOffset(ms)),
}

