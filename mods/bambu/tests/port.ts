// A bare `$` for modules that take the engine: process.run/open/read, fs, env, clock, all scripted.
// Calls are recorded in `calls` so a test can assert what ran, in order.
export type Piece = { stream: 'stdout' | 'stderr'; text: string } | { exit: { code: number | null; signal: string | null } }

export type PortWorld = {
  files: Set<string>
  env: Record<string, string>
  hookEnv: Record<string, string>
  runs: Array<(argv: readonly string[]) => { exitCode: number; stdout: string; stderr: string } | undefined>
  children: Piece[][] // one script per process.open, consumed in order
  calls: string[]
  opens: Array<{ argv: readonly string[]; env?: Record<string, string> }>
  now: number
}

export const portWorld = (o: Partial<PortWorld> = {}): PortWorld => ({
  files: new Set(), env: {}, hookEnv: { CLAUDE_PLUGIN_DATA: '/data' }, runs: [], children: [], calls: [], opens: [], now: 0, ...o,
})

export function port(w: PortWorld): any {
  let token = 0
  const pending = new Map<string, Piece[]>()
  return {
    clock: { now: async () => w.now, sleep: async (ms: number) => void (w.now += ms) },
    env: { get: async (n: string) => w.env[n] },
    fs: {
      exists: async (p: string) => w.files.has(p),
      remove: async (p: string) => void (w.calls.push(`rm ${p}`), w.files.delete(p)),
      rename: async (a: string, b: string) => {
        w.calls.push(`mv ${a} ${b}`)
        if (!w.files.has(a)) throw new Error('ENOENT')
        w.files.delete(a)
        w.files.add(b)
      },
    },
    process: {
      hookEnv: async () => w.hookEnv,
      run: async (argv: readonly string[]) => {
        w.calls.push(argv.join(' '))
        for (const r of w.runs) {
          const out = r(argv)
          if (out) return out
        }
        throw new Error(`cannot start ${argv[0]}`)
      },
      open: async (req: { argv: readonly string[]; env?: Record<string, string> }) => {
        w.opens.push(req)
        const script = w.children.shift()
        if (!script) throw new Error('cannot start')
        const t = `t${++token}`
        pending.set(t, [...script])
        return { token: t }
      },
      read: async ({ token: t }: { token: string }) => {
        const q = pending.get(t)
        const p = q?.shift()
        if (!p) throw new Error('token ended')
        return p
      },
      send: async ({ token: t, text }: { token: string; text: string }) => void w.calls.push(`send ${t} ${text.trim()}`),
      end: async ({ token: t }: { token: string }) => void w.calls.push(`end ${t}`),
      signal: async ({ token: t, signal }: { token: string; signal: string }) => void w.calls.push(`signal ${t} ${signal}`),
      close: async ({ token: t }: { token: string }) => void (w.calls.push(`close ${t}`), pending.delete(t)),
    },
    ui: { status: () => {}, log: () => {} },
  }
}
