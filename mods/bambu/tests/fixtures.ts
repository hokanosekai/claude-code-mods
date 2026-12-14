import type { PrinterState, Slot } from '../types'
import { emptyPrinter } from '../hooks/model'

export const NOW = Date.UTC(2026, 11, 13, 18, 42, 0)

export const printing = (o: Partial<PrinterState> = {}): PrinterState => ({
  ...emptyPrinter('P1S'),
  serial4: 'AB12',
  connection: 'online',
  lastMessageAt: NOW - 2_000,
  job: { state: 'RUNNING', percent: 62, remainingMin: 74, layer: 87, totalLayers: 140, file: 'benchy_PLA.3mf', plate: 1 },
  temps: { nozzle: { current: 219.6, target: 220 }, bed: { current: 55, target: 55 }, chamber: 31 },
  ams: [
    {
      id: 0, humidityLevel: 2, humidityPct: null, temp: 28,
      slots: [
        { global: 0, local: 0, empty: false, type: 'PLA', brand: 'PLA Basic', color: '0A2989FF', remain: 78, presetId: 'GFA00' },
        { global: 1, local: 1, empty: false, type: 'PLA', brand: 'PLA Matte', color: 'FFFFFFFF', remain: 40, presetId: 'GFA01' },
        { global: 2, local: 2, empty: false, type: 'PETG', brand: 'PETG HF', color: '000000FF', remain: null, presetId: 'GFG02' },
        { global: 3, local: 3, empty: true, type: null, brand: null, color: null, remain: null, presetId: null },
      ],
    },
  ],
  external: { global: 254, local: 0, empty: false, type: 'TPU', brand: null, color: 'FF0000FF', remain: null, presetId: null },
  activeSlot: { kind: 'ams', global: 0 },
  ...o,
})

// the live case: slot 1 PETG translucent, slot 2 PLA Basic black, slot 3 PLA Basic white, slot 4 empty
const slot = (local: number, type: string | null, brand: string | null, color: string | null): Slot =>
  ({ global: local, local, empty: type === null, type, brand, color, remain: 50, presetId: null })
export const live = () =>
  printing({
    ams: [{ id: 0, humidityLevel: 2, humidityPct: null, temp: 28, slots: [
      slot(0, 'PETG', 'PETG Translucent', 'F0F0F0FF'), slot(1, 'PLA', 'PLA Basic', '000000FF'), slot(2, 'PLA', 'PLA Basic', 'FFFFFFFF'), slot(3, null, null, null),
    ] }],
    external: null,
  })
