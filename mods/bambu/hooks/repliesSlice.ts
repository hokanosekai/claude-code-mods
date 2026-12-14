// Answers of the slicing RPC methods and the job events, rebuilt strictly (same rules as replies.ts).
import type { SliceJob, SliceSummary } from '../types'
import { text } from './replies'
import { index, isObj, list, num, oneOf, str } from './shape'

export function toStarted(raw: unknown): { jobId: string } | null {
  return isObj(raw) && typeof raw.jobId === 'string' && /^[0-9a-f]{16}$/.test(raw.jobId) ? { jobId: raw.jobId } : null
}

function toSummary(raw: unknown): SliceSummary | null {
  if (!isObj(raw) || typeof raw.sliceId !== 'string' || !/^s_[0-9a-f]{12}$/.test(raw.sliceId)) return null
  if (typeof raw.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(raw.sha256)) return null
  return {
    sliceId: raw.sliceId, sha256: raw.sha256,
    plates: list(raw.plates, 64, x => {
      if (!isObj(x)) return null
      const i = index(x.index)
      return i === null ? null : {
        index: i, timeSec: num(x.timeSec),
        grams: list(x.grams, 32, g => num(g)),
        warnings: list(x.warnings, 10, w => (typeof w === 'string' ? text(w, 200) : null)),
      }
    }),
    machine: text(raw.machine, 120), process: text(raw.process, 120),
    filaments: list(raw.filaments, 16, x => (typeof x === 'string' ? text(x, 120) : null)),
    overrides: list(raw.overrides, 20, x => (isObj(x) && str(x.key) ? { key: text(x.key, 60), value: text(x.value, 60), reason: text(x.reason, 200) } : null)),
    warnings: list(raw.warnings, 10, x => (typeof x === 'string' ? text(x, 200) : null)),
  }
}

// A slice.status answer or a `job` event.
export function toSliceJob(raw: unknown): SliceJob | null {
  if (!isObj(raw) || typeof raw.jobId !== 'string' || !/^[0-9a-f]{16}$/.test(raw.jobId)) return null
  const state = oneOf(['running', 'done', 'failed'] as const, raw.state)
  if (!state) return null
  const e = raw.error
  return {
    jobId: raw.jobId, state,
    percent: Math.min(100, Math.max(0, Math.round(num(raw.percent) ?? 0))),
    message: text(raw.message, 80),
    error: isObj(e) ? { code: text(e.code, 40), message: text(e.message, 300) } : null,
    result: toSummary(raw.result),
  }
}
