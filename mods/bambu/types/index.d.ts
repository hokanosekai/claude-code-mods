// Shared types of the bambu mod and its $.state contract.
// Self-contained on purpose: `claude plugin validate` reads this file alone.

export type Connection = 'connecting' | 'online' | 'reconnecting' | 'offline' | 'auth_failed' | 'bad_serial' | 'stale'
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

export type HelperPhase = 'unconfigured' | 'no_printer' | 'installing' | 'starting' | 'running' | 'failed' | 'incompatible'

export type HelperStatus = {
  phase: HelperPhase
  detail: string | null // one line, masked
  version: string | null
}

export type SliceSummary = {
  sliceId: string
  sha256: string
  plates: { index: number; timeSec: number | null; grams: number[]; warnings: string[] }[]
  machine: string // preset names: untrusted, framed before Claude reads them
  process: string
  filaments: string[]
  overrides: { key: string; value: string; reason: string }[]
  warnings: string[]
}

export type SliceJob = {
  jobId: string
  state: 'running' | 'done' | 'failed'
  percent: number // 0..100
  message: string
  error: { code: string; message: string } | null
  result: SliceSummary | null
}

// The progress of one print sent to the printer: upload, then project_file. Written by the helper's `print` events.
export type PrintTask = {
  printId: string // p_<12 hex>, chosen by the helper
  phase: 'uploading' | 'sending' | 'sent' | 'failed'
  percent: number // 0..100, the upload
  acked: boolean // phase sent: the printer confirmed project_file
  error: { code: string; message: string } | null
}

// What the watcher remembers so that a wake-up is never sent twice (it survives a reload with the rest of `$.state`).
export type WakeKind = 'first_layer' | 'error' | 'paused' | 'finish' | 'failed' | 'connection_lost' | 'print_failed'
export type Wake = { kind: WakeKind; run: number; code: string | null; percent: number | null; layer: number | null; elapsedMin: number | null; job: string | null }
export type WatchState = {
  run: number // bumped at each new print
  job: string | null // short slice id of the print the mod started, null for a print started elsewhere
  startedAt: number | null
  active: boolean // a print is under watch
  fired: Record<string, number> // dedup key -> when it fired (ms)
  ownPauseAt: number | null // the mod paused it itself at this time
  startedSentAt: number | null // project_file sent and acknowledged at this time, the printer has not started yet
  queue: Wake[] // wake-ups waiting for a free turn
  recent: { kind: WakeKind; at: number }[] // the last three, for the panel
}

declare module 'claude-code' {
  interface PluginState {
    bambu: {
      printers: Shaped<Record<string, PrinterState>>
      helper: Shaped<HelperStatus>
      tick: Shaped<number> // last ticker time (ms): redraws freshness
      gen: Shaped<number> // bumped at each session.start: only the newest supervisor acts
      slices: Shaped<Record<string, SliceJob>> // the four newest slice jobs, by job id
      prints: Shaped<Record<string, PrintTask>> // the two newest prints sent, by print id
      watch: Shaped<WatchState>
    }
  }
}
