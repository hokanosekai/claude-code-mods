// Answers of the helper's write path (action.prepare, action.commit, print.preview) and its `print` events,
// rebuilt strictly like the other replies: a wrong type is dropped, strings are bounded.
import type { PrintTask } from '../types'
import { type Inspect3mf, toInspect } from './replies3mf'
import { text } from './replies'
import { index, isObj, list, num, oneOf } from './shape'

export type Bound = { source: 'preset' | 'hard'; lo: number; hi: number }

export type Summary =
  | { kind: 'pause' | 'resume' | 'stop' }
  | { kind: 'temp'; target: 'nozzle' | 'bed'; celsius: number; bound: Bound }
  | { kind: 'ams_slot'; slot: number; filament: string; trayType: string; trayInfoIdx: string; color: string; tempMin: number; tempMax: number }
  | { kind: 'print'; sliceId: string; sha256: string; plate: number; external: boolean; useAms: boolean; amsMapping: number[]; subtask: string }

export type Prepared = { token: string; ttlSec: number; summary: Summary }

const TOKEN = /^[0-9a-f]{16}$/
export const SLICE_ID = /^[su]_[0-9a-f]{12}$/

function toSummary(kind: unknown, s: unknown): Summary | null {
  if (kind === 'pause' || kind === 'resume' || kind === 'stop') return { kind }
  if (!isObj(s)) return null
  if (kind === 'temp') {
    const target = oneOf(['nozzle', 'bed'] as const, s.target)
    const celsius = num(s.celsius)
    const b = s.bound
    const source = isObj(b) ? oneOf(['preset', 'hard'] as const, b.source) : null
    if (!target || celsius === null || !isObj(b) || !source || num(b.lo) === null || num(b.hi) === null) return null
    return { kind, target, celsius, bound: { source, lo: num(b.lo) as number, hi: num(b.hi) as number } }
  }
  if (kind === 'ams_slot') {
    const slot = index(s.slot)
    const lo = num(s.tempMin)
    const hi = num(s.tempMax)
    if (slot === null || lo === null || hi === null) return null
    return { kind, slot, filament: text(s.filament, 120), trayType: text(s.trayType, 20), trayInfoIdx: text(s.trayInfoIdx, 20), color: text(s.color, 8), tempMin: lo, tempMax: hi }
  }
  if (kind === 'print') {
    const plate = index(s.plate)
    if (plate === null || typeof s.sliceId !== 'string' || !SLICE_ID.test(s.sliceId) || typeof s.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(s.sha256)) return null
    return {
      kind, sliceId: s.sliceId, sha256: s.sha256, plate, external: s.external === true, useAms: s.useAms === true,
      amsMapping: list(s.amsMapping, 32, x => (typeof x === 'number' && Number.isInteger(x) ? x : null)), subtask: text(s.subtask, 60),
    }
  }
  return null
}

export function toPrepared(raw: unknown): Prepared | null {
  if (!isObj(raw) || typeof raw.token !== 'string' || !TOKEN.test(raw.token)) return null
  const summary = toSummary(raw.kind, raw.summary)
  return summary ? { token: raw.token, ttlSec: index(raw.ttlSec) ?? 0, summary } : null
}

export type Committed = { sent: boolean; acked: boolean; printId: string | null }

export function toCommitted(raw: unknown): Committed | null {
  if (!isObj(raw)) return null
  const printId = typeof raw.printId === 'string' && /^p_[0-9a-f]{12}$/.test(raw.printId) ? raw.printId : null
  return { sent: raw.sent === true, acked: raw.acked === true, printId }
}

export type Preview = { sliceId: string; sha256: string; external: boolean; inspect: Inspect3mf }

export function toPreview(raw: unknown): Preview | null {
  if (!isObj(raw) || typeof raw.sliceId !== 'string' || !SLICE_ID.test(raw.sliceId) || typeof raw.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(raw.sha256)) return null
  const inspect = toInspect(raw.inspect)
  return inspect ? { sliceId: raw.sliceId, sha256: raw.sha256, external: raw.external === true, inspect } : null
}

export function toStaged(raw: unknown): { sliceId: string; sha256: string } | null {
  return isObj(raw) && typeof raw.sliceId === 'string' && /^u_[0-9a-f]{12}$/.test(raw.sliceId) && typeof raw.sha256 === 'string' && /^[0-9a-f]{64}$/.test(raw.sha256)
    ? { sliceId: raw.sliceId, sha256: raw.sha256 }
    : null
}

// A `print` event from the helper.
export function toPrintTask(raw: unknown): PrintTask | null {
  if (!isObj(raw) || typeof raw.printId !== 'string' || !/^p_[0-9a-f]{12}$/.test(raw.printId)) return null
  const phase = oneOf(['uploading', 'sending', 'sent', 'failed'] as const, raw.phase)
  if (!phase) return null
  const e = raw.error
  return {
    printId: raw.printId, phase, percent: Math.min(100, Math.max(0, Math.round(num(raw.percent) ?? 0))), acked: raw.acked === true,
    error: isObj(e) ? { code: text(e.code, 40), message: text(e.message, 300) } : null,
  }
}
