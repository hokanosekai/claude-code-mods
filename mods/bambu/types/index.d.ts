// Shared types of the bambu mod and its $.state contract.
// Self-contained on purpose: `claude plugin validate` reads this file alone.

export type Connection = 'connecting' | 'online' | 'reconnecting' | 'offline' | 'auth_failed' | 'stale'
export type JobState = 'IDLE' | 'PREPARE' | 'RUNNING' | 'PAUSE' | 'FINISH' | 'FAILED' | 'UNKNOWN'
export type Model = 'P1S' | 'P1P' | 'X1C' | 'X1' | 'A1' | 'A1M'

export type Temp = { current: number | null; target: number | null }

export type Slot = {
  global: number // ams.id * 4 + local; 254 for the external spool
  local: number // 0..3 inside its AMS
  empty: boolean
  type: string | null
  brand: string | null
  color: string | null // RRGGBBAA as the printer sends it
  remain: number | null // percent, null when unknown (no RFID)
  presetId: string | null // tray_info_idx
}

export type Ams = {
  id: number
  humidityLevel: number | null // 1..5 index on some firmwares
  humidityPct: number | null // percent when the firmware sends humidity_raw
  temp: number | null
  slots: Slot[]
}

export type ActiveSlot = { kind: 'ams'; global: number } | { kind: 'external' } | { kind: 'none' }

export type PrinterState = {
  id: string // local id, never the serial
  serial4: string // last 4 characters of the serial, for display
  model: Model
  connection: Connection
  commands: 'ok' | 'refused_by_firmware' | 'unknown'
  retry: { attempt: number; nextRetryAt: number } | null
  lastMessageAt: number | null // ms since epoch
  job: {
    state: JobState
    percent: number | null
    remainingMin: number | null
    layer: number | null
    totalLayers: number | null
    file: string | null // untrusted, sanitized before display
    plate: number | null
  }
  temps: { nozzle: Temp; bed: Temp; chamber: number | null }
  ams: Ams[]
  external: Slot | null
  activeSlot: ActiveSlot
  errors: { code: string; label: string | null }[]
  task: { kind: 'slice' | 'upload'; progress: number | null } | null
}

export type HelperPhase = 'unconfigured' | 'installing' | 'starting' | 'running' | 'failed' | 'incompatible'

export type HelperStatus = {
  phase: HelperPhase
  detail: string | null // one line, masked
  version: string | null
  crashes: number[] // exit times (ms) within the last 5 minutes
}

declare module 'claude-code' {
  interface PluginState {
    bambu: {
      printers: Shaped<Record<string, PrinterState>>
      helper: Shaped<HelperStatus>
      tick: Shaped<number> // last ticker time (ms): redraws freshness
      gen: Shaped<number> // bumped at each session.start: only the newest supervisor acts
    }
  }
}
