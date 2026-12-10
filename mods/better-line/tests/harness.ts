// Shared by the mounted tests: stands for the engine beneath the mod. Not a test file.
import { mock } from 'claude-code/testing'

export const NOW = Date.parse('2026-10-03T12:00:00Z')
export const MIN = 60_000
export const HOUR = 60 * MIN
export const at = (ms: number) => new Date(NOW + ms).toISOString()

export type Limit = { kind: string; percentUsed: number; resetsAt?: string }
export type Usage = { rateLimits: Limit[]; cost?: { usd: number }; context?: { percent?: number } }

// Mutable: a test changes a field, then fires the event that makes the mod look again.
export type World = {
  usage: Usage | null // null: session.usage rejects
  model: string | null // null: session.model rejects
  copy: Record<string, unknown> | null // null: outside a repository
  files: string[] // changed files vcs.diff reports
  usageGate?: Promise<void> // when set, session.usage answers only once it resolves
  detectGate?: Promise<void> // when set, the next vcs.detect answers (with the copy held when it started) once it resolves
  onDetect?: () => void // called when a vcs.detect starts
  detectFails?: number // while positive, vcs.detect rejects and counts down
}

export const REPO = {
  vcs: 'git',
  root: '/home/user/dotfiles',
  mainRoot: '/home/user/dotfiles',
  revision: 'abc1234def5678',
  branch: 'main',
  defaultBranch: 'main',
  remote: null,
}

export const world = (over: Partial<World> = {}): World => ({
  usage: {
    rateLimits: [
      { kind: 'five_hour', percentUsed: 10, resetsAt: at(2 * HOUR + 45 * MIN) },
      { kind: 'seven_day', percentUsed: 86, resetsAt: at(44 * HOUR) },
    ],
    cost: { usd: 0.3 },
    context: { percent: 14 },
  },
  model: 'claude-opus-5-5',
  copy: REPO,
  files: [],
  ...over,
})

export function engine(on: any, w: World) {
  const clock = mock.clock(on, { now: NOW })
  const calls = { detect: 0, diff: 0 }
  on('session.start', (_$: any, e: any) => ({ sessionId: 's', cwd: e.cwd }))
  on('session.cwd', () => ({ value: '/home/user/dotfiles' }))
  on('session.usage', async () => {
    const gate = w.usageGate
    if (gate) await gate
    return w.usage
      ? { value: { startedAt: NOW, ...w.usage, context: { window: 200_000, ...w.usage.context } } }
      : { deny: 'usage down' }
  })
  on('session.model', () => (w.model === null ? { deny: 'model down' } : { value: w.model }))
  on('vcs.detect', async () => {
    calls.detect++
    w.onDetect?.()
    if (w.detectFails) {
      w.detectFails--
      throw new Error('detect down')
    }
    const copy = w.copy
    const gate = w.detectGate
    w.detectGate = undefined
    if (gate) await gate
    return copy
  })
  on('vcs.diff', () => (calls.diff++, {
    base: 'head',
    files: w.files.map(path => ({ path, renamedFrom: null, added: 1, removed: 0, isBinary: false, isUntracked: false })),
  }))
  on('session.measure', (_$: any, e: any) => ({ changed: e.changed }))
  on('turn.complete', () => ({ text: '' }))
  on('turn.step', async function* () {
    return { turnId: 't', index: 0, answer: '', toolUses: [], stopReason: 'end_turn', usage: null } as any
  })
  on('ui.render', ($: any, e: any) => $.ui.resolve(e).Text({ children: 'engine band' }))
  return { clock, calls }
}

export const band = (bodyColumns = 120) => ({
  component: 'AbovePrompt',
  props: { hasSurvey: false, isWorking: false, maxRows: 10, bodyColumns },
})

export const start = ($: any) => $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })

export const mount = ($: any, bodyColumns = 120, surface: 'terminal' | 'desktop' = 'terminal') =>
  $.ui.mount({ plugin: 'better-line', surface, ...band(bodyColumns) } as any)

export const measure = ($: any, rateLimits: Limit[], usd?: number, percent?: number) =>
  $.session.measure({
    context: { window: 200_000, percent },
    rateLimits,
    cost: usd === undefined ? undefined : { usd },
    changed: ['rateLimits', 'context', 'cost'],
  })

export const complete = ($: any) => $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer' })

// One main-loop model request, drained: what a real turn does before the answer.
export async function step($: any, over: Record<string, unknown> = {}) {
  for await (const _chunk of $.turn.step({ turnId: 't', index: 0, model: 'claude-opus-5-5', messageCount: 1, ...over })) {
    // the chunks are the engine's; only the hooks' side effects matter here
  }
}

// Every Text in the band, in order, joined into the line as drawn.
export async function line(ui: any) {
  const texts: any[] = (await ui.findAll({ type: 'Text' })) ?? []
  return texts.map(t => t.text).filter(t => t !== 'engine band').join('')
}
