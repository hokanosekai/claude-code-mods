// The helper's stdout protocol: JSON lines, one event each.
import type { ActiveSlot, Ams, Connection, JobState, PrinterState, Slot, Temp } from '../types'
import { PRINTER_ID, asModel } from './model'
import { clean } from './sanitize'

export const PROTOCOL = 1

export type HelperEvent =
  | { t: 'hello'; version: string; protocol: number }
  | { t: 'state'; id: string; state: PrinterState }
  | { t: 'log'; level: 'info' | 'warn' | 'error'; msg: string }

const MAX_LINE = 1_000_000

// Returns a push function: feed it pieces of stdout, it returns the complete, non-empty lines.
// A line over the limit is dropped whole: its tail is discarded up to the next newline.
export function lineBuffer(max = MAX_LINE): (text: string) => string[] {
  let rest = ''
  let discarding = false
  return text => {
    let data = text
    if (discarding) {
      const i = data.indexOf('\n')
      if (i < 0) return []
      data = data.slice(i + 1)
      discarding = false
    }
    const parts = (rest + data).split('\n')
    rest = parts.pop() ?? ''
    if (rest.length > max) {
      rest = ''
      discarding = true
    }
    return parts.map(l => l.trim()).filter(l => l !== '' && l.length <= max)
  }
}

const isObj = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v)

const CONNECTIONS: readonly Connection[] = ['connecting', 'online', 'reconnecting', 'offline', 'auth_failed', 'stale']
const JOB_STATES: readonly JobState[] = ['IDLE', 'PREPARE', 'RUNNING', 'PAUSE', 'FINISH', 'FAILED', 'UNKNOWN']
const COMMANDS = ['ok', 'refused_by_firmware', 'unknown'] as const

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const pct = (v: unknown): number | null => {
  const n = num(v)
  return n === null ? null : Math.min(100, Math.max(0, n))
}
// Stored strings are bounded by code point, so a cut never splits a surrogate pair.
const MAX_STR = 200
const cut = (v: string, max: number): string => {
  const chars = Array.from(v)
  return chars.length > max ? chars.slice(0, max).join('') : v
}
const str = (v: unknown): string | null => (typeof v === 'string' ? cut(v, MAX_STR) : null)
const index = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null)
const oneOf = <T extends string>(list: readonly T[], v: unknown): T | null => ((list as readonly unknown[]).includes(v) ? (v as T) : null)

const toTemp = (v: unknown): Temp => (isObj(v) ? { current: num(v.current), target: num(v.target) } : { current: null, target: null })

function toSlot(v: unknown): Slot | null {
  if (!isObj(v)) return null
  const global = index(v.global)
  const local = index(v.local)
  if (global === null || local === null) return null
  return {
    global,
    local,
    empty: v.empty === true,
    type: str(v.type),
    brand: str(v.brand),
    color: str(v.color),
    remain: pct(v.remain),
    presetId: str(v.presetId),
  }
}

function toAms(v: unknown): Ams | null {
  if (!isObj(v)) return null
  const id = index(v.id)
  if (id === null) return null
  const slots = Array.isArray(v.slots) ? v.slots.map(toSlot).filter((s): s is Slot => s !== null) : []
  return { id, humidityLevel: num(v.humidityLevel), humidityPct: pct(v.humidityPct), temp: num(v.temp), slots }
}

function toActive(v: unknown): ActiveSlot {
  if (isObj(v)) {
    if (v.kind === 'external') return { kind: 'external' }
    const g = index(v.global)
    if (v.kind === 'ams' && g !== null) return { kind: 'ams', global: g }
  }
  return { kind: 'none' }
}

// Rebuilds a PrinterState from untrusted JSON: only well-typed fields survive, the rest is null or dropped.
// Returns null when the identity, the connection, the job state or the containers are unusable.
export function toState(raw: unknown): PrinterState | null {
  if (!isObj(raw) || typeof raw.id !== 'string') return null
  const connection = oneOf(CONNECTIONS, raw.connection)
  if (connection === null || !isObj(raw.job) || !isObj(raw.temps)) return null
  const jobState = oneOf(JOB_STATES, raw.job.state)
  if (jobState === null) return null
  const j = raw.job
  const t = raw.temps
  const retry =
    isObj(raw.retry) && num(raw.retry.attempt) !== null && num(raw.retry.nextRetryAt) !== null
      ? { attempt: num(raw.retry.attempt) as number, nextRetryAt: num(raw.retry.nextRetryAt) as number }
      : null
  const kind = isObj(raw.task) ? oneOf(['slice', 'upload'] as const, raw.task.kind) : null
  return {
    id: raw.id,
    serial4: typeof raw.serial4 === 'string' && /^[A-Za-z0-9]{0,4}$/.test(raw.serial4) ? raw.serial4 : '',
    model: asModel(raw.model),
    connection,
    commands: oneOf(COMMANDS, raw.commands) ?? 'unknown',
    retry,
    lastMessageAt: num(raw.lastMessageAt),
    job: {
      state: jobState,
      percent: pct(j.percent),
      remainingMin: num(j.remainingMin),
      layer: num(j.layer),
      totalLayers: num(j.totalLayers),
      file: str(j.file),
      plate: num(j.plate),
    },
    temps: { nozzle: toTemp(t.nozzle), bed: toTemp(t.bed), chamber: num(t.chamber) },
    ams: Array.isArray(raw.ams) ? raw.ams.map(toAms).filter((a): a is Ams => a !== null) : [],
    external: toSlot(raw.external),
    activeSlot: toActive(raw.activeSlot),
    errors: Array.isArray(raw.errors)
      ? raw.errors.flatMap(e => (isObj(e) && str(e.code) !== null ? [{ code: str(e.code) as string, label: str(e.label) }] : []))
      : [],
    task: kind !== null && isObj(raw.task) ? { kind, progress: num(raw.task.progress) } : null,
  }
}

const LEVELS = ['info', 'warn', 'error'] as const

export function parseLine(line: string): HelperEvent | null {
  let v: unknown
  try {
    v = JSON.parse(line)
  } catch {
    return null
  }
  if (!isObj(v)) return null
  if (v.t === 'hello' && typeof v.version === 'string' && typeof v.protocol === 'number')
    return { t: 'hello', version: clean(v.version, 40), protocol: v.protocol }
  if (v.t === 'state' && typeof v.id === 'string') {
    const state = toState(v.state)
    return state !== null && state.id === v.id && v.id === PRINTER_ID ? { t: 'state', id: v.id, state } : null
  }
  if (v.t === 'log' && (LEVELS as readonly unknown[]).includes(v.level) && typeof v.msg === 'string')
    return { t: 'log', level: v.level, msg: cut(v.msg, 500) }
  return null
}
