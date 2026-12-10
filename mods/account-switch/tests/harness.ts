// Stands for the engine beneath the mod: an in-memory file system, env and identity. Fake files only.
export const SENTINEL = 'SENTINEL-SECRET-do-not-print'
export const DIR = '/cfg'
export const creds = (tag: string) => JSON.stringify({ tag, secret: SENTINEL })

export type World = {
  files: Map<string, { text: string; version: number }>
  versions: number
  failWrite?: (path: string) => boolean // a write to this path rejects
  failRead?: (path: string) => boolean // a read of this path rejects
  failCreds?: boolean // write of live credentials rejects
  racing?: boolean // a conditional write on the live file misses
  status?: string | undefined // last $.ui.status text
  seen: string[] // every string that left the mod toward the user
}

export const world = (files: Record<string, string> = {}, over: Partial<World> = {}): World => {
  const w: World = { files: new Map(), versions: 0, seen: [], ...over }
  for (const [p, t] of Object.entries(files)) w.files.set(`${DIR}/${p}`, { text: t, version: ++w.versions })
  return w
}

const enoent = (p: string) => ({ deny: `read ${p} failed: ENOENT` })

export function engine(on: any, w: World, env: Record<string, string> = { CLAUDE_CONFIG_DIR: DIR }) {
  on('session.start', (_$: any, e: any) => ({ sessionId: 's', cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'account' } }))
  on('env.get', (_$: any, e: any) => ({ value: env[e.name] }))
  const ok = (value: unknown = undefined) => ({ value })
  on('fs.read', (_$: any, e: any) => {
    if (w.failRead?.(e.path)) return { deny: `read ${e.path} failed: EIO` }
    const f = w.files.get(e.path)
    return f ? ok(f.text) : enoent(e.path)
  })
  on('fs.stat', (_$: any, e: any) => {
    const f = w.files.get(e.path)
    return f ? ok({ kind: 'file', size: f.text.length, mtimeMs: 0, isLink: false, version: f.version }) : enoent(e.path)
  })
  on('fs.list', (_$: any, e: any) =>
    ok(
      [...w.files.keys()]
        .filter(p => p.startsWith(e.path + '/') && !p.slice(e.path.length + 1).includes('/'))
        .map(p => ({ name: p.slice(e.path.length + 1), kind: 'file', size: 0, mtimeMs: 0, isLink: false })),
    ))
  on('fs.write', (_$: any, e: any) => {
    if (w.failWrite?.(e.path) || (w.failCreds && e.path === `${DIR}/.credentials.json`)) return { deny: `write ${e.path} failed: EACCES` }
    if (e.ifVersion !== undefined) {
      const cur = w.files.get(e.path)?.version ?? 0
      if (w.racing || cur !== e.ifVersion) return ok({ isSet: false, version: cur })
      const version = ++w.versions
      w.files.set(e.path, { text: e.text, version })
      return ok({ isSet: true, version })
    }
    w.files.set(e.path, { text: e.text, version: ++w.versions })
    return ok()
  })
  on('fs.rename', (_$: any, e: any) => {
    if (w.failWrite?.(e.to)) return { deny: `rename ${e.to} failed: EACCES` }
    const f = w.files.get(e.from)
    if (!f) return enoent(e.from)
    w.files.delete(e.from)
    w.files.set(e.to, { text: f.text, version: ++w.versions })
    return ok()
  })
  on('fs.remove', (_$: any, e: any) => (w.files.delete(e.path), ok()))
  on('ui.status', (_$: any, e: any) => ((w.status = e.text), { value: undefined }))
  on('ui.toast', (_$: any, e: any) => (w.seen.push(String(e.text)), { value: undefined }))
  on('ui.log', (_$: any, e: any) => (w.seen.push(String(e.text ?? '')), { value: undefined }))
}

export const start = ($: any) => $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })

export async function account($: any, w: World, args = '') {
  const { text } = await $.command.run({ command: 'account', args })
  w.seen.push(String(text))
  return String(text)
}

export const file = (w: World, p: string) => w.files.get(`${DIR}/${p}`)?.text
