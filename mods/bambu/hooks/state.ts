// The mod's $.state: printers by local id, the helper's status, a tick for freshness, a supervisor generation.
import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { HelperStatus, PrinterState } from '../types'
import { PRINTER_ID } from './model'
import { statusLine } from './render'

// Change a shape tag when the stored value's fields change: an older value is then declined.
export const printersAtom = atom({ plugin: 'bambu', key: 'printers' } as const, {} as Record<string, PrinterState>, { shape: 'p1' })
export const helperAtom = atom(
  { plugin: 'bambu', key: 'helper' } as const,
  { phase: 'unconfigured', detail: null, version: null, crashes: [] } as HelperStatus,
  { shape: 'h1' },
)
export const tickAtom = atom({ plugin: 'bambu', key: 'tick' } as const, 0, { shape: 't1' })
export const genAtom = atom({ plugin: 'bambu', key: 'gen' } as const, 0, { shape: 'g1' })

export async function printer($: EngineInterface): Promise<PrinterState | null> {
  return (await read($, printersAtom))[PRINTER_ID] ?? null
}

export async function refreshStatus($: EngineInterface): Promise<void> {
  try {
    const [p, now] = await Promise.all([printer($), $.clock.now()])
    $.ui.status(statusLine(p, now))
  } catch {}
}

export async function putPrinter($: EngineInterface, p: PrinterState): Promise<void> {
  await update($, printersAtom, all => ({ ...all, [p.id]: p }))
  await refreshStatus($)
}

// After a reload the last state is kept but shown stale until the helper speaks again.
export async function markStale($: EngineInterface): Promise<void> {
  await update($, printersAtom, all => {
    const out: Record<string, PrinterState> = {}
    for (const [k, p] of Object.entries(all)) out[k] = p.connection === 'online' ? { ...p, connection: 'stale' } : p
    return out
  })
  await refreshStatus($)
}

export async function setHelper($: EngineInterface, patch: Partial<HelperStatus>): Promise<void> {
  await update($, helperAtom, h => ({ ...h, ...patch }))
}
