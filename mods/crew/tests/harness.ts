// Stands for the engine beneath the mod: an in-memory versioned store, scripted processes, fs reads, and capture of ui, send and submit.
export type ExecResult = { code: number; stdout: string; stderr: string }

export type World = {
  store: Map<string, { value: unknown; version: number }>
  versions: number
  storeLockFails?: number // next N versioned writes reject (refused lock)
  racing?: number | ((key: string) => boolean) // a conditional write misses: N times (a number, decremented per miss) or while the fn returns true; each miss bumps the stored version as if another writer landed
  env: Record<string, string>
  hookEnv: Record<string, string> // CLAUDE_PID, CLAUDE_CODE_SESSION_ID
  sessionId: string // what $.session.id() answers
  execs: string[][] // every argv $.process.run saw, in order
  unmatched: string[][] // the argv that matched no answer
  answers: Map<string, ExecResult | ((argv: string[]) => ExecResult)> // looked up by argv.join(' '), then argv[0]
  files: Map<string, string> // $.fs.read answers; a missing path is a read denied ENOENT
  stats?: Map<string, { kind: 'file' | 'dir' | 'other'; realPath?: string }> // $.fs.stat answers; a missing path is ENOENT
  cwd?: string // $.session.cwd() answers; default /work
  now: number
  toasts: string[]
  logs: string[]
  beforeWrite?: (op: 'set' | 'delete', key: string) => void // runs in a versioned write before its version check: mutate w.store to model another writer
  sendFails?: (to: string) => boolean // a send to this address answers not delivered
  sent: { to: string; text: string }[] // every send tried, delivered or not
  submitted: string[]
  commands?: { command: string; args?: string }[] // every $.command.run, in order
  commandFails?: boolean // $.command.run rejects
  statuses?: string[] // every $.ui.status text, in order; '' for a clear
}

export function world(over: Partial<World> = {}): World {
  const sessionId = over.sessionId ?? 's1'
  return {
  store: new Map(),
    versions: 0,
    env: {},
    sessionId,
    execs: [],
    unmatched: [],
    answers: new Map(),
    files: new Map(),
    now: 0,
    toasts: [],
    logs: [],
    sent: [],
    submitted: [],
    ...over,
    // the session id in the hook env follows sessionId unless hookEnv sets it itself
    hookEnv: { CLAUDE_PID: '1000', CLAUDE_CODE_SESSION_ID: sessionId, ...over.hookEnv },
  }
}

const NOT_FOUND: ExecResult = { code: 127, stdout: '', stderr: 'not found' }
const ok = (value: unknown = undefined) => ({ value })
const deny = (deny: string) => ({ deny })

function exec(w: World, argv: string[]): ExecResult {
  w.execs.push([...argv])
  const a = w.answers.get(argv.join(' ')) ?? w.answers.get(argv[0] ?? '')
  if (a === undefined) w.unmatched.push([...argv])
  return a === undefined ? NOT_FOUND : typeof a === 'function' ? a(argv) : a
}

// The store fakes shared by the engine hooks and port(): each takes the op's event and answers the engine's shape.
function storeOps(w: World) {
  // A versioned write: refused lock first, then racing or a stale version answer isSet false.
  const raced = (key: string) => {
    if (typeof w.racing === 'number') return w.racing > 0 ? (w.racing--, true) : false
    return w.racing?.(key) ?? false
  }
  const guarded = (op: 'set' | 'delete', e: any) => {
    if (e.ifVersion === undefined) return undefined
    if ((w.storeLockFails ?? 0) > 0) {
      w.storeLockFails = (w.storeLockFails ?? 0) - 1
      return deny(`store lock on ${e.key} refused`)
    }
    w.beforeWrite?.(op, e.key)
    const entry = w.store.get(e.key)
    if (entry && raced(e.key)) entry.version = ++w.versions // another writer landed
    else if (!entry && raced(e.key)) return { cur: 0 }
    const cur = w.store.get(e.key)?.version ?? 0
    return cur !== e.ifVersion ? { cur } : undefined
  }
  return {
    get(e: any): any {
      const c = w.store.get(e.key)
      return e.isVersioned ? { value: c?.value, version: c?.version ?? 0 } : ok(c?.value)
    },
    set(e: any): any {
      const g: any = guarded('set', e)
      if (g?.deny) return g
      if (g) return ok({ isSet: false, version: g.cur })
      const version = ++w.versions
      w.store.set(e.key, { value: e.value, version })
      return e.ifVersion === undefined ? ok() : ok({ isSet: true, version })
    },
    delete(e: any): any {
      const g: any = guarded('delete', e)
      if (g?.deny) return g
      if (g) return ok({ isDeleted: false, version: g.cur })
      const had = w.store.delete(e.key)
      if (e.ifVersion === undefined) return (w.versions++, ok())
      return ok(had ? { isDeleted: true, version: ++w.versions } : { isDeleted: false, version: 0 })
    },
    keys: (): any => ok([...w.store.keys()]),
  }
}

// Wires the fake engine on the test's `on`, over the world. Needs `on`: hooks cannot be installed without it.
export function engine(on: any, w: World) {
  const store = storeOps(w)
  on('session.start', (_$: any, e: any) => ({ sessionId: w.sessionId, cwd: e.cwd }))
  on('env.get', (_$: any, e: any) => ok(w.env[e.name]))
  on('session.id', () => ok(w.sessionId))
  on('session.cwd', () => ok(w.cwd ?? '/work'))
  on('process.hookEnv', () => ok({ ...w.hookEnv }))
  on('process.run', (_$: any, e: any) => {
    const r = exec(w, [...e.argv])
    return ok({ exitCode: r.code, stdout: r.stdout, stderr: r.stderr, isStdoutTruncated: false, isStderrTruncated: false })
  })
  on('fs.read', (_$: any, e: any) => {
    const t = w.files.get(e.path)
    return t === undefined ? deny(`read ${e.path} failed: ENOENT`) : ok(t)
  })

  on('store.get', (_$: any, e: any) => store.get(e))
  on('store.set', (_$: any, e: any) => store.set(e))
  on('store.delete', (_$: any, e: any) => store.delete(e))
  on('store.keys', () => store.keys())

  on('ui.toast', (_$: any, e: any) => (w.toasts.push(String(e.text)), ok()))
  on('ui.log', (_$: any, e: any) => (w.logs.push(String(e.text)), ok()))
  on('session.send', (_$: any, e: any) => {
    w.sent.push({ to: String(e.to), text: e.text })
    return w.sendFails?.(String(e.to)) ? { isDelivered: false, reason: 'unreachable' } : { isDelivered: true }
  })
  on('prompt.submit', (_$: any, e: any) => (w.submitted.push(e.text), { text: e.text }))

  on('clock.now', () => ok(w.now))
  on('clock.sleep', (_$: any, e: any) => ((w.now += e.ms), ok()))
}

// The engine's own `$` raises only engine events; store, process, fs and the rest are reachable from inside a
// plugin whose source calls them. A test therefore loads an inline plugin (self-contained, closes over nothing)
// that runs on session.start and reports its result as one JSON ui.log line, which `report` reads back.
export const start = ($: any) => $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
export const report = (w: World): any => {
  const line = w.logs.filter(l => l.startsWith('@@')).at(-1)
  if (line === undefined) throw new Error(`no probe line was logged; logs: ${JSON.stringify(w.logs)}`)
  return JSON.parse(line.slice(2))
}

// A world wired to the fake engine on the test's `on`.
export const boot = (on: any, over: Partial<World> = {}): World => {
  const w = world(over)
  engine(on, w)
  return w
}

// A bare port over the world for unit tests of modules that take `$`: a plain object, so the host scan never
// applies. It behaves as the engine hooks do (shared fakes); a deny throws, as the real `$` rejects.
export function port(w: World): any {
  const store = storeOps(w)
  const val = (r: any) => {
    if (r && typeof r === 'object' && 'deny' in r) throw new Error(r.deny)
    return r && typeof r === 'object' && 'value' in r && Object.keys(r).length === 1 ? r.value : r
  }
  return {
    store: {
      get: async (key: string, o?: any) => val(store.get({ key, ...o })),
      set: async (key: string, value: unknown, o?: any) => val(store.set({ key, value, ...o })),
      delete: async (key: string, o?: any) => val(store.delete({ key, ...o })),
      keys: async () => val(store.keys()),
    },
    process: {
      run: async (argv: string[], _o?: any) => {
        const r = exec(w, [...argv])
        return { exitCode: r.code, stdout: r.stdout, stderr: r.stderr, isStdoutTruncated: false, isStderrTruncated: false }
      },
      hookEnv: async () => ({ ...w.hookEnv }),
    },
    fs: {
      stat: async (path: string, o?: any) => {
        const s = w.stats?.get(path)
        if (s === undefined) throw new Error(`stat ${path} failed: ENOENT`)
        return { kind: s.kind, size: 0, mtimeMs: 0, isLink: false, ...(o?.resolve ? { realPath: s.realPath ?? path } : {}) }
      },
      read: async (path: string) => {
        const t = w.files.get(path)
        if (t === undefined) throw new Error(`read ${path} failed: ENOENT`)
        return t
      },
    },
    env: { get: async (n: string) => w.env[n] },
    clock: { now: async () => w.now, sleep: async (ms: number) => void (w.now += ms) },
    session: {
      id: async () => w.sessionId,
      cwd: async () => w.cwd ?? '/work',
      machine: async () => ({ sysname: 'Linux', release: '6', machine: 'x86_64', packageManagers: [], runtimes: [] }),
      send: async ({ to, text }: { to: string; text: string }) => {
        w.sent.push({ to: String(to), text })
        return w.sendFails?.(String(to)) ? { isDelivered: false, reason: 'unreachable' } : { isDelivered: true }
      },
    },
    command: {
      run: async (c: { command: string; args?: string }) => {
        if (w.commandFails) throw new Error('command refused')
        ;(w.commands ??= []).push(c)
        return { text: '' }
      },
    },
    prompt: { submit: async ({ text }: { text: string }) => (w.submitted.push(text), { text }) },
    ui: {
      toast: async (t: string) => void w.toasts.push(String(t)),
      log: async (t: string) => void w.logs.push(String(t)),
      status: (t?: string) => void (w.statuses ??= []).push(t ?? ''),
    },
  }
}
