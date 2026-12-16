// Starts one crew session: validate, reserve in the registry, then open a terminal through the first backend that works.
import { BACKENDS } from './backends'
import { execOf } from './backends/exec'
import type { Exec } from './backends/types'
import { checkArgs, EPHEMERAL, SLUG, underRoots, validName, type Config } from './config'
import { candidates, type Candidate } from './detect'
import { launchLine } from './line'
import { countActive, KEY, reserve, type Entry } from './registry'
import { cas, listEntries, SKIP } from './store'

export type SpawnReq = {
  scope: string
  kind: 'durable' | 'ephemeral'
  cwd: string
  scratch?: boolean // cwd is the configured scratch folder: no roots, no .git check
  brief: string
  group: string
  agent?: string
  model?: string
  args: string[]
  env: Record<string, string>
  spawnedBy: string
  spawner?: { pid: number; procStart: string }
  via: 'command' | 'tool' | 'wake'
}
export type SpawnOut =
  | { ok: true; scope: string; backend: string; note?: string; trustWait: boolean }
  | { ok: true; dryRun: string[]; backend: string }
  | { ok: false; message: string }

export const NEEDS_CWD = 'x- needs cwd (or set [defaults] scratch)'

const claudeCache = new Map<string, string>()

const newNonce = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('')

// The dry-run is printed: env values (secrets may sit in a scope env) show as K=***.
function masked(line: string[]): string[] {
  const at = line.findIndex((t) => t.startsWith('/') && !t.startsWith('/usr/bin/env'))
  return line.map((t, i) => (i > 0 && (at < 0 || i < at) && /^[A-Z_][A-Z0-9_]*=/.test(t) && !t.startsWith('CREW_') ? `${t.slice(0, t.indexOf('='))}=***` : t))
}

const msgOf = (e: unknown) => (e instanceof Error ? e.message : String(e))

async function isFile($: any, path: string): Promise<boolean> {
  try {
    return (await $.fs.stat(path)).kind === 'file'
  } catch {
    return false
  }
}

// Never runs $SHELL (fish and others do not take `$1`): PATH is scanned with stat, then a plain `sh -c command -v`.
export async function resolveClaude($: any, cfg: Config): Promise<string> {
  const name = cfg.command[0] ?? 'claude'
  if (name.startsWith('/')) return name
  const hit = claudeCache.get(name)
  if (hit !== undefined) {
    if (await isFile($, hit)) return hit
    claudeCache.delete(name)
  }
  const dirs = String((await $.env.get('PATH')) ?? '').split(':').filter((d) => d.startsWith('/'))
  for (const d of dirs) {
    const path = `${d.replace(/\/+$/, '')}/${name}`
    if (await isFile($, path)) {
      claudeCache.set(name, path)
      return path
    }
  }
  try {
    const r = await $.process.run(['/bin/sh', '-c', 'command -v "$1"', 'crew', name], { timeoutMs: 5000 })
    const out = String(r.stdout ?? '').trim()
    if (r.exitCode === 0 && out.startsWith('/') && !out.includes('\n')) {
      claudeCache.set(name, out)
      return out
    }
  } catch {
    // falls through to the error below
  }
  throw new Error(`crew: cannot find ${name} on PATH`)
}

// claude inherits trust from a parent folder: any ancestor (or the folder itself) accepted counts.
export async function isTrusted($: any, cwd: string): Promise<boolean> {
  try {
    const dir = await $.env.get('CLAUDE_CONFIG_DIR')
    const path = dir ? `${dir}/.claude.json` : `${await $.env.get('HOME')}/.claude.json`
    const projects = JSON.parse(String(await $.fs.read(path)))?.projects
    if (projects === null || typeof projects !== 'object') return false
    let p = cwd
    for (;;) {
      if (projects[p]?.hasTrustDialogAccepted === true) return true
      if (p === '/' || p === '') return false
      p = p.slice(0, p.lastIndexOf('/')) || '/'
    }
  } catch {
    return false
  }
}

async function dropReservation($: any, scope: string, since: number): Promise<void> {
  await cas<Entry>($, KEY.entry(scope), (cur) => (cur && cur.state === 'pending' && cur.pendingSince === since ? undefined : SKIP))
}

async function statOf($: any, path: string): Promise<{ kind: string; realPath?: string } | null> {
  try {
    return await $.fs.stat(path, { resolve: true })
  } catch {
    return null
  }
}

async function hasBin(exec: Exec, bin: string): Promise<boolean> {
  return (await exec(['/bin/sh', '-c', 'command -v "$1"', 'crew', bin])).exitCode === 0
}

export async function detect($: any, cfg: Config, exec: Exec): Promise<{ list: Candidate[]; env: Record<string, string | undefined> }> {
  const env: Record<string, string | undefined> = {
    TMUX: await $.env.get('TMUX'),
    KITTY_LISTEN_ON: await $.env.get('KITTY_LISTEN_ON'),
    KITTY_WINDOW_ID: await $.env.get('KITTY_WINDOW_ID'),
    SSH_CONNECTION: await $.env.get('SSH_CONNECTION'),
    DISPLAY: await $.env.get('DISPLAY'),
    WAYLAND_DISPLAY: await $.env.get('WAYLAND_DISPLAY'),
    TERMINAL: await $.env.get('TERMINAL'),
    SHELL: await $.env.get('SHELL'),
  }
  let platform = 'linux'
  try {
    const m = await $.session.machine()
    if (String(m?.sysname).toLowerCase() === 'darwin') platform = 'darwin'
  } catch {
    // keep linux
  }
  const found = new Map<string, boolean>()
  for (const b of ['x-terminal-emulator', 'tmux']) found.set(b, await hasBin(exec, b))
  const list = candidates({ forced: cfg.backend, env, platform, has: (b) => found.get(b) === true })
  return { list, env }
}

export async function spawn($: any, cfg: Config, req: SpawnReq, opts: { dryRun: boolean; now: number }): Promise<SpawnOut> {
  const fail = (message: string): SpawnOut => ({ ok: false, message })
  const { scope, kind } = req
  if (kind === 'durable') {
    if (!SLUG.test(scope) || scope === 'lead' || scope === 'user' || scope.startsWith('x-')) return fail(`invalid scope name: ${scope}`)
  } else if (!EPHEMERAL.test(scope)) return fail(`invalid ephemeral scope name: ${scope}`)
  if (req.agent !== undefined && !validName(req.agent)) return fail(`invalid agent: ${req.agent}`)
  if (req.model !== undefined && !validName(req.model)) return fail(`invalid model: ${req.model}`)
  const args = [...cfg.command.slice(1), ...req.args]
  const argErr = checkArgs(args)
  if (argErr) return fail(argErr)

  const st = await statOf($, req.cwd)
  if (st === null || st.kind !== 'dir' || !st.realPath) return fail(`${req.cwd} is not a directory`)
  const cwd = st.realPath
  if (!req.scratch && !underRoots(cwd, cfg.roots)) return fail(`${req.cwd} is outside roots`)
  if (kind === 'ephemeral' && !req.scratch && (await statOf($, `${cwd}/.git`)) === null) return fail(`${req.cwd} is not a git checkout (no .git)`)

  const trusted = await isTrusted($, cwd)
  if (!trusted && req.via !== 'command') return fail(`open claude once in ${req.cwd} first (folder not trusted yet)`)

  if (opts.dryRun) {
    try {
      const line = launchLine({ scope, claude: await resolveClaude($, cfg), envDrop: cfg.envDrop, env: req.env, agent: req.agent, model: req.model, args, nonce: '0'.repeat(32) })
      const exec = await execOf($)
      const { list, env } = await detect($, cfg, exec)
      for (const id of list) {
        try {
          if (await BACKENDS[id].probe(exec, env)) return { ok: true, dryRun: masked(line), backend: id }
        } catch {
          // a probe that throws is a backend that does not work
        }
      }
      return { ok: true, dryRun: masked(line), backend: 'none' }
    } catch (e) {
      return fail(msgOf(e))
    }
  }

  const overMsg = (entries: Entry[]) =>
    `crew: ${countActive(entries)}/${cfg.maxSessions} sessions running: ${entries.map((e) => e.scope).join(', ')}`
  const before = await listEntries($, opts.now)
  if (countActive(before) >= cfg.maxSessions) return fail(overMsg(before))

  const nonce = newNonce()
  let refused: 'live' | 'starting' | null = null
  const r = await cas<Entry>($, KEY.entry(scope), (cur) => {
    const res = reserve(cur, { scope, kind, spawnedBy: req.spawnedBy, ...(req.spawner ? { spawner: req.spawner } : {}), cwd, group: req.group, backend: '', brief: req.brief, nonce, trustWait: !trusted }, opts.now)
    if (res.ok) return res.entry
    refused = res.reason
    return SKIP
  })
  if (!r.ok) return fail(`crew: cannot reserve ${scope} (${r.reason})`)
  if (refused) return fail(refused === 'live' ? `${scope} is already running` : `${scope} is starting`)

  try {
    const after = await listEntries($, opts.now)
    if (countActive(after) > cfg.maxSessions) {
      await dropReservation($, scope, opts.now)
      return fail(overMsg(after.filter((e) => e.scope !== scope)))
    }

    const claude = await resolveClaude($, cfg)
    const line = launchLine({ scope, claude, envDrop: cfg.envDrop, env: req.env, agent: req.agent, model: req.model, args, nonce })
    const exec = await execOf($)
    const { list, env } = await detect($, cfg, exec)

    const errors: string[] = []
    for (const id of list) {
      const b = BACKENDS[id]
      let handle: string | undefined
      try {
        if (!(await b.probe(exec, env))) {
          errors.push(`${id}: not available`)
          continue
        }
        const out = await b.launch(exec, { group: req.group, title: scope, cwd, line, env })
        if (!out.ok) {
          claudeCache.delete(cfg.command[0] ?? 'claude')
          errors.push(`${id}: ${out.error}`)
          continue
        }
        handle = out.handle
      } catch (e) {
        claudeCache.delete(cfg.command[0] ?? 'claude')
        errors.push(`${id}: ${msgOf(e)}`)
        continue
      }
      let applied = false
      const u = await cas<Entry>($, KEY.entry(scope), (cur) => {
        const mine = cur && ((cur.state === 'pending' && cur.pendingSince === opts.now) || (cur.state === 'live' && cur.scope === scope))
        if (!cur || !mine) return SKIP
        applied = true
        return { ...cur, backend: id, ...(handle ? { handle } : {}) }
      })
      if (!u.ok || !applied) await $.ui.log(`crew: could not record backend ${id} for ${scope}${u.ok ? '' : ` (${u.reason})`}`)
      try {
        if (b.layout) await b.layout(exec, req.group)
      } catch (e) {
        await $.ui.log(`crew: layout failed for ${req.group}: ${msgOf(e)}`)
      }
      return { ok: true, scope, backend: id, ...(b.note ? { note: b.note } : {}), trustWait: !trusted }
    }
    await dropReservation($, scope, opts.now)
    return fail(errors.length ? `crew: no terminal backend worked: ${errors.join('; ')}` : 'crew: no terminal backend found, run /crew doctor')
  } catch (e) {
    try {
      await dropReservation($, scope, opts.now)
    } catch {
      // the reservation expires on its own
    }
    return fail(msgOf(e))
  }
}
