// The helper's stdout protocol: JSON lines, one event each.
import type { PrinterState } from '../types'

export const PROTOCOL = 1

export type HelperEvent =
  | { t: 'hello'; version: string; protocol: number }
  | { t: 'state'; id: string; state: PrinterState }
  | { t: 'log'; level: 'info' | 'warn' | 'error'; msg: string }

const MAX_LINE = 1_000_000

// Returns a push function: feed it pieces of stdout, it returns the complete, non-empty lines.
export function lineBuffer(max = MAX_LINE): (text: string) => string[] {
  let rest = ''
  return text => {
    const parts = (rest + text).split('\n')
    rest = parts.pop() ?? ''
    if (rest.length > max) rest = ''
    return parts.map(l => l.trim()).filter(l => l !== '')
  }
}

const isObj = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v)

function isState(s: unknown): s is PrinterState {
  return (
    isObj(s) &&
    typeof s.id === 'string' &&
    typeof s.connection === 'string' &&
    isObj(s.job) &&
    isObj(s.temps) &&
    Array.isArray(s.ams) &&
    Array.isArray(s.errors)
  )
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
    return { t: 'hello', version: v.version, protocol: v.protocol }
  if (v.t === 'state' && typeof v.id === 'string' && isState(v.state)) return { t: 'state', id: v.id, state: v.state }
  if (v.t === 'log' && (LEVELS as readonly unknown[]).includes(v.level) && typeof v.msg === 'string')
    return { t: 'log', level: v.level, msg: v.msg.slice(0, 500) }
  return null
}
