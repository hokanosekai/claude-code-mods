export type Repo = { name: string; branch?: string; dirty: boolean }
export type UsageWindow = { kind: string; percentUsed: number; resetsAt?: string }
export type Sample = { t: number; pct: number; resetsAt?: string }
export type Snapshot = {
  repo?: Repo
  model?: string
  contextPercent?: number
  windows: UsageWindow[]
  costUsd?: number
}

declare module 'claude-code' {
  interface PluginState {
    'better-line': {
      snapshot: Snapshot
      tick: number
      effort: string | null
      samples: Sample[]
    }
  }
}
