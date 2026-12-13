// Constants and pure helpers over PrinterState.
import type { Connection, Model, PrinterState } from '../types'

export const PRINTER_ID = 'main'
export const STALE_MS = 75_000

export const emptyPrinter = (model: Model): PrinterState => ({
  id: PRINTER_ID,
  serial4: '',
  model,
  connection: 'connecting',
  commands: 'unknown',
  retry: null,
  lastMessageAt: null,
  job: { state: 'UNKNOWN', percent: null, remainingMin: null, layer: null, totalLayers: null, file: null, plate: null },
  temps: { nozzle: { current: null, target: null }, bed: { current: null, target: null }, chamber: null },
  ams: [],
  external: null,
  activeSlot: { kind: 'none' },
  errors: [],
  task: null,
})

// The connection the UI shows: an "online" printer that has been silent too long is stale.
export function shownConnection(p: PrinterState, now: number): Connection {
  if (p.connection === 'online' && (p.lastMessageAt === null || now - p.lastMessageAt > STALE_MS)) return 'stale'
  return p.connection
}

export const MODELS: readonly Model[] = ['P1S', 'P1P', 'X1C', 'X1', 'A1', 'A1M']
export const asModel = (v: unknown): Model => (MODELS as readonly unknown[]).includes(v) ? (v as Model) : 'P1S'
