// Stands for the engine beneath the mod: a versioned in-memory fs, env, ui capture and a scripted ui.ask.
import { mock } from 'claude-code/testing'

export const DIR = '/cfg'
export const FILE = `${DIR}/reminders.json`

export type World = {
  files: Map<string, { text: string; version: number }>
  versions: number
  failWrite?: (path: string) => boolean // a write to this path is denied
  failRead?: (path: string) => boolean // a read of this path is denied
  racing?: boolean // a conditional write misses (another writer got in first)
  beforeWrite?: (path: string) => void // runs at the start of every write, to let another writer get in first
  afterStat?: (path: string) => void // runs after a stat answered, to let a write land before the read
  status?: string | undefined // last $.ui.status text
  toasts: string[] // every $.ui.toast text, in order
  asks: string[] // every question put to $.ui.ask, in order
  answers: string[] // scripted answers, consumed in order: a label, or 'reject' (no UI, as in -p)
  cwd: string // session cwd
  real?: Record<string, string> // path -> realPath answered to a stat { resolve: true } (the path then also exists)
}

export const world = (files: Record<string, string> = {}, over: Partial<World> = {}): World => {
  const w: World = { files: new Map(), versions: 0, toasts: [], asks: [], answers: [], cwd: '/work', ...over }
  for (const [p, t] of Object.entries(files)) w.files.set(`${DIR}/${p}`, { text: t, version: ++w.versions })
  return w
}

type Out = { value: unknown } | { deny: string }
const enoent = (p: string): Out => ({ deny: `read ${p} failed: ENOENT` })
const ok = (value: unknown = undefined): Out => ({ value })

// The fs events as plain functions over the world: what the hooks answer, callable straight from a test.
export const fsOps = (w: World) => ({
  read: (e: { path: string }): Out => {
    if (w.failRead?.(e.path)) return { deny: `read ${e.path} failed: EIO` }
    const f = w.files.get(e.path)
    return f ? ok(f.text) : enoent(e.path)
  },
  // stat carries the version a conditional write must quote (0 = absent)
  stat: (e: { path: string; resolve?: boolean }): Out => {
    const f = w.files.get(e.path)
    const real = w.real?.[e.path]
    if (real !== undefined) return ok({ kind: 'directory', size: 0, mtimeMs: 0, isLink: true, version: 0, ...(e.resolve ? { realPath: real } : {}) })
    const r = f ? ok({ kind: 'file', size: f.text.length, mtimeMs: 0, isLink: false, version: f.version }) : enoent(e.path)
    w.afterStat?.(e.path)
    return r
  },
  list: (e: { path: string }): Out =>
    ok(
      [...w.files.keys()]
        .filter(p => p.startsWith(e.path + '/') && !p.slice(e.path.length + 1).includes('/'))
        .map(p => ({ name: p.slice(e.path.length + 1), kind: 'file', size: 0, mtimeMs: 0, isLink: false })),
    ),
  // with ifVersion: { isSet, version } (isSet false on a stale version or w.racing); without: plain overwrite
  write: (e: { path: string; text: string; ifVersion?: number }): Out => {
    w.beforeWrite?.(e.path)
    if (w.failWrite?.(e.path)) return { deny: `write ${e.path} failed: EACCES` }
    if (e.ifVersion !== undefined) {
      const cur = w.files.get(e.path)?.version ?? 0
      if (w.racing || cur !== e.ifVersion) return ok({ isSet: false, version: cur })
      const version = ++w.versions
      w.files.set(e.path, { text: e.text, version })
      return ok({ isSet: true, version })
    }
    w.files.set(e.path, { text: e.text, version: ++w.versions })
    return ok()
  },
  rename: (e: { from: string; to: string }): Out => {
    if (w.failWrite?.(e.to)) return { deny: `rename ${e.to} failed: EACCES` }
    const f = w.files.get(e.from)
    if (!f) return enoent(e.from)
    w.files.delete(e.from)
    w.files.set(e.to, { text: f.text, version: ++w.versions })
    return ok()
  },
  remove: (e: { path: string }): Out => (w.files.delete(e.path), ok()),
})

// Wires the fake engine on the test's `on`. `now` starts mock.clock (ms since epoch); returns that clock
// (now, advance, set, settle). Env defaults to CLAUDE_CONFIG_DIR=/cfg.
export function engine(on: any, w: World, env: Record<string, string> = { CLAUDE_CONFIG_DIR: DIR }, now = 0) {
  const clock = mock.clock(on, { now })
  const fs = fsOps(w)
  on('session.start', (_$: any, e: any) => ({ sessionId: 's', cwd: e.cwd }))
  on('env.get', (_$: any, e: any) => ({ value: env[e.name] }))
  for (const k of Object.keys(fs) as (keyof typeof fs)[]) on(`fs.${k}` as any, (_$: any, e: any) => (fs[k] as any)(e))
  on('ui.status', (_$: any, e: any) => ((w.status = e.text), { value: undefined }))
  on('ui.toast', (_$: any, e: any) => (w.toasts.push(String(e.text)), { value: undefined }))
  // $.ui.ask rides a tool.call of AskUserQuestion: answer from the queue, or deny like a -p run.
  on('tool.call', { tool: 'AskUserQuestion' } as any, (_$: any, e: any) => {
    const qs = e.questions // the hook event carries the questions at its top level
    const q = qs?.[0]?.question
    w.asks.push(String(q))
    const a = w.answers.shift()
    if (a === undefined || a === 'reject') return { deny: 'no one to ask' }
    return { result: { questions: qs, answers: { [String(q)]: a } } }
  })
  return clock
}

export const start = ($: any, w?: World) => $.session.start({ surface: 'terminal', isInteractive: true, cwd: w?.cwd ?? '/work' })

// Text of a file under DIR, undefined when absent.
export const file = (w: World, p = 'reminders.json') => w.files.get(`${DIR}/${p}`)?.text

// A bare engine port over the world, for unit tests of modules that take `$` (env + fs only): a deny throws,
// as the real $.fs rejects. No hooks, no clock.
export function port(w: World, env: Record<string, string> = { CLAUDE_CONFIG_DIR: DIR }): any {
  const ops = fsOps(w)
  const call = (k: keyof typeof ops) => async (path: string, a?: any, b?: any) => {
    const r = (ops[k] as any)(k === 'write' ? { path, text: a, ...b } : k === 'stat' ? { path, ...a } : { path })
    if ('deny' in r) throw new Error(r.deny)
    return r.value
  }
  return {
    env: { get: async (n: string) => env[n] },
    fs: { read: call('read'), stat: call('stat'), list: call('list'), write: call('write') },
    session: { cwd: async () => w.cwd },
    // $.ui.ask per the types: resolves to the chosen label (string), rejects with no one to ask.
    // The scripted answers are consumed in order; 'reject' or an empty queue rejects.
    ui: {
      ask: async (q: string) => {
        w.asks.push(q)
        const a = w.answers.shift()
        if (a === undefined || a === 'reject') throw new Error('no one to ask')
        return a
      },
    },
  }
}
