// Config model and validation for crew.toml. Pure: no `$`, no engine calls.
// First security guard: scope names, cwd roots, forbidden permission flags, env names.
import { parseToml, type TomlValue } from './toml'

export type Wake = 'auto' | 'ask'
export type ScopeConf = {
  name: string
  cwd: string
  brief: string
  group: string
  agent?: string
  model?: string
  args: string[]
  env: Record<string, string>
  acceptFrom: string[]
  wake: Wake
  autostart: boolean
}
export type Config = {
  command: string[]
  backend: 'auto' | 'kitty' | 'tmux' | 'window'
  roots: string[]
  scratch?: string // folder for x- sessions started without a cwd: absolute, not bound to roots or git
  maxSessions: number
  ephemeralIdleMin: number // x- sessions with no turn for this long end themselves; 0 disables
  maxWakesPerMin: number
  pairLimit: number // messages per ordered pair per sliding hour
  protocolCheck: 'off' | 'warn' | 'strict'
  protocol: { file: string; mode: 'extend' | 'replace' } | null
  autoLead: boolean
  envDrop: string[]
  scopes: Record<string, ScopeConf>
}
export type ConfError = { file: string; line: number; message: string }
type Result = { ok: true; config: Config } | { ok: false; errors: ConfError[] }
type Table = Record<string, TomlValue>

export const FORBIDDEN_ARGS = ['--dangerously-skip-permissions', '--allow-dangerously-skip-permissions', '--permission-mode', '--settings', '--setting-sources', '--permission-prompt-tool']
export const DEFAULTS: Omit<Config, 'scopes' | 'roots'> = {
  pairLimit: 30,
  protocolCheck: 'warn',
  protocol: null,
  command: ['claude'],
  backend: 'auto',
  maxSessions: 8,
  ephemeralIdleMin: 120,
  maxWakesPerMin: 3,
  autoLead: false,
  envDrop: [],
}
export const SLUG = /^[a-z][a-z0-9-]{1,31}$/
export const EPHEMERAL = /^x-[a-z0-9][a-z0-9-]{0,29}$/
const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/
const FUTURE_BACKENDS = ['ptyxis', 'wezterm', 'zellij', 'gnome-terminal', 'konsole', 'xfce4', 'wt', 'iterm', 'terminal-app', 'ghostty']
const BACKENDS = ['auto', 'kitty', 'tmux', 'window']
const PROTOCOL_CHECKS = ['off', 'warn', 'strict']

const own = (t: object, k: string) => Object.prototype.hasOwnProperty.call(t, k)
const isTable = (v: unknown): v is Table => typeof v === 'object' && v !== null && !Array.isArray(v)

export function expandHome(p: string, home: string): string {
  if (p === '~') return home
  return p.startsWith('~/') ? home.replace(/\/+$/, '') + p.slice(1) : p
}

function normalize(p: string): string {
  const out: string[] = []
  for (const seg of p.split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') out.pop()
    else out.push(seg)
  }
  return '/' + out.join('/')
}

// Lexical only: symlinks are resolved by the launcher, not here.
export function underRoots(path: string, roots: string[]): boolean {
  const p = normalize(path)
  return roots.some((r) => {
    if (!r.startsWith('/')) return false
    const n = normalize(r)
    return n !== '/' && (p === n || p.startsWith(n + '/'))
  })
}

export function checkArgs(args: string[]): string | null {
  for (const a of args) {
    const l = a.toLowerCase()
    const bad = FORBIDDEN_ARGS.find((f) => l === f || l.startsWith(f + '='))
    if (bad) return `argument ${bad} is forbidden`
  }
  return null
}

export const validName = (s: string) => /^[A-Za-z0-9][A-Za-z0-9._:\[\]-]*$/.test(s)
const validAcceptFrom = (s: string) => s === '*' || s === 'lead' || SLUG.test(s) || (/^[a-z*][a-z0-9*-]*$/.test(s) && s.split('*').length === 2)

class Ctx {
  errors: ConfError[] = []
  constructor(readonly file: string) {}
  err(message: string) {
    this.errors.push({ file: this.file, line: 0, message })
  }
  unknown(t: Table, path: string, known: string[]) {
    for (const k of Object.keys(t)) if (!known.includes(k)) this.err(`unknown key ${path}.${k}`)
  }
  str(t: Table, k: string, path: string): string | undefined {
    if (!own(t, k)) return undefined
    const v = t[k]
    if (typeof v === 'string') return v
    this.err(`${path}.${k} must be a string`)
    return undefined
  }
  bool(t: Table, k: string, path: string): boolean | undefined {
    if (!own(t, k)) return undefined
    const v = t[k]
    if (typeof v === 'boolean') return v
    this.err(`${path}.${k} must be a boolean`)
    return undefined
  }
  int(t: Table, k: string, path: string, lo: number, hi: number): number | undefined {
    if (!own(t, k)) return undefined
    const v = t[k]
    if (typeof v !== 'number' || !Number.isInteger(v)) {
      this.err(`${path}.${k} must be an integer`)
      return undefined
    }
    if (v < lo || v > hi) {
      this.err(`${path}.${k} must be ${lo}..${hi}`)
      return undefined
    }
    return v
  }
  strs(t: Table, k: string, path: string): string[] | undefined {
    if (!own(t, k)) return undefined
    const v = t[k]
    if (Array.isArray(v) && v.every((x) => typeof x === 'string')) return v as string[]
    this.err(`${path}.${k} must be an array of strings`)
    return undefined
  }
}

function buildDefaults(c: Ctx, d: Table, home: string): Omit<Config, 'scopes'> {
  const P = 'defaults'
  c.unknown(d, P, ['command', 'backend', 'roots', 'scratch', 'ephemeral_idle_min', 'max_sessions', 'max_wakes_per_min', 'pair_limit', 'protocol_check', 'auto_lead', 'env_drop'])
  const out: Omit<Config, 'scopes'> = { ...DEFAULTS, roots: [home] }
  const command = c.strs(d, 'command', P)
  if (command) {
    if (command.length === 0) c.err(`${P}.command must not be empty`)
    else {
      out.command = command
      const e = checkArgs(command.slice(1))
      if (e) c.err(`${P}.command: ${e}`)
    }
  }
  const backend = c.str(d, 'backend', P)
  if (backend !== undefined) {
    if (BACKENDS.includes(backend)) out.backend = backend as Config['backend']
    else c.err(FUTURE_BACKENDS.includes(backend) ? `backend ${JSON.stringify(backend)} arrives in v0.3` : `unknown backend ${JSON.stringify(backend)}`)
  }
  const roots = c.strs(d, 'roots', P)
  if (roots) {
    const abs = roots.map((r) => expandHome(r, home))
    const badRoot = abs.find((r) => !r.startsWith('/'))
    if (badRoot !== undefined) c.err(`${P}.roots entry ${JSON.stringify(badRoot)} must be an absolute path`)
    else if (abs.some((r) => normalize(r) === '/')) c.err(`${P}.roots must not contain "/"`)
    else if (abs.length === 0) c.err(`${P}.roots must not be empty`)
    else out.roots = abs.map(normalize)
  }
  const scratch = c.str(d, 'scratch', P)
  if (scratch !== undefined) {
    const abs = expandHome(scratch, home)
    if (!abs.startsWith('/')) c.err(`${P}.scratch must be an absolute path`)
    else if (normalize(abs) === '/') c.err(`${P}.scratch must not be "/"`)
    else out.scratch = normalize(abs)
  }
  out.ephemeralIdleMin = c.int(d, 'ephemeral_idle_min', P, 0, 1440) ?? out.ephemeralIdleMin
  out.maxSessions = c.int(d, 'max_sessions', P, 1, 64) ?? out.maxSessions
  out.maxWakesPerMin = c.int(d, 'max_wakes_per_min', P, 0, 60) ?? out.maxWakesPerMin
  out.pairLimit = c.int(d, 'pair_limit', P, 1, 1000) ?? out.pairLimit
  const check = c.str(d, 'protocol_check', P)
  if (check !== undefined) {
    if (PROTOCOL_CHECKS.includes(check)) out.protocolCheck = check as Config['protocolCheck']
    else c.err(`${P}.protocol_check must be "off", "warn" or "strict"`)
  }
  out.autoLead = c.bool(d, 'auto_lead', P) ?? out.autoLead
  const drop = c.strs(d, 'env_drop', P)
  if (drop) {
    for (const n of drop.filter((x) => !ENV_NAME.test(x))) c.err(`${P}.env_drop invalid env name ${JSON.stringify(n)}`)
    out.envDrop = drop
  }
  return out
}

function buildProtocol(c: Ctx, t: Table, roots: string[], home: string): Config['protocol'] {
  const P = 'protocol'
  c.unknown(t, P, ['file', 'mode'])
  const raw = c.str(t, 'file', P)
  const mode = c.str(t, 'mode', P) ?? 'extend'
  if (mode !== 'extend' && mode !== 'replace') c.err(`${P}.mode must be "extend" or "replace"`)
  if (raw === undefined) {
    if (own(t, 'mode')) c.err(`${P}.mode needs ${P}.file`)
    return null
  }
  const file = expandHome(raw, home)
  if (!file.startsWith('/')) {
    c.err(`${P}.file must be an absolute path`)
    return null
  }
  if (!underRoots(file, [...roots, `${home.replace(/\/+$/, '')}/.config`])) {
    c.err(`${P}.file is outside roots and ~/.config`)
    return null
  }
  return { file: normalize(file), mode: mode === 'replace' ? 'replace' : 'extend' }
}

function buildScope(c: Ctx, name: string, t: Table, roots: string[], home: string): ScopeConf | null {
  const P = `scope.${name}`
  const before = c.errors.length
  if (name === 'lead' || name === 'user' || name === 'user-session') c.err(`${P}: ${name} is reserved`)
  else if (!SLUG.test(name) || name.startsWith('x-')) c.err(`${P}: invalid scope name ${JSON.stringify(name)} (x- is reserved for ephemerals)`)
  c.unknown(t, P, ['cwd', 'brief', 'group', 'agent', 'model', 'args', 'env', 'accept_from', 'wake', 'autostart'])
  const agent = c.str(t, 'agent', P)
  const model = c.str(t, 'model', P)
  for (const [k, v] of [['agent', agent], ['model', model]] as const)
    if (v !== undefined && !validName(v)) c.err(`${P}.${k} invalid name ${JSON.stringify(v)}`)
  const rawCwd = c.str(t, 'cwd', P)
  let cwd = ''
  if (rawCwd === undefined) {
    if (!own(t, 'cwd')) c.err(`${P}.cwd is required`)
  } else {
    cwd = expandHome(rawCwd, home)
    if (!cwd.startsWith('/')) c.err(`${P}.cwd must be an absolute path`)
    else if (!underRoots(cwd, roots)) c.err(`${P}.cwd is outside roots`)
    else cwd = normalize(cwd)
  }
  const brief = c.str(t, 'brief', P)
  if (brief === undefined) {
    if (!own(t, 'brief')) c.err(`${P}.brief is required`)
  } else if (brief.trim() === '') c.err(`${P}.brief is required`)
  const group = c.str(t, 'group', P) ?? name
  if (own(t, 'group') && !SLUG.test(group)) c.err(`${P}.group invalid slug ${JSON.stringify(group)}`)
  const args = c.strs(t, 'args', P) ?? []
  const argErr = checkArgs(args)
  if (argErr) c.err(`${P}.args: ${argErr}`)
  const env: Record<string, string> = {}
  if (own(t, 'env')) {
    const e = t.env
    if (!isTable(e)) c.err(`${P}.env must be a table`)
    else
      for (const [k, v] of Object.entries(e)) {
        if (!ENV_NAME.test(k)) c.err(`${P}.env invalid env name ${JSON.stringify(k)}`)
        else if (k === 'CREW_SCOPE') c.err(`${P}.env.CREW_SCOPE is set by crew`)
        else if (k.startsWith('CREW_')) c.err(`${P}.env.${k}: CREW_* is reserved by crew`)
        else if (k.startsWith('LD_') || k.startsWith('DYLD_')) c.err(`${P}.env.${k}: LD_* and DYLD_* are refused`)
        else if (typeof v !== 'string') c.err(`${P}.env.${k} must be a string`)
        else env[k] = v
      }
  }
  const acceptFrom = c.strs(t, 'accept_from', P) ?? ['lead']
  for (const a of acceptFrom.filter((x) => !validAcceptFrom(x))) c.err(`${P}.accept_from invalid entry ${JSON.stringify(a)}`)
  const wake = c.str(t, 'wake', P) ?? 'ask'
  if (wake !== 'auto' && wake !== 'ask') c.err(`${P}.wake must be "auto" or "ask"`)
  const autostart = c.bool(t, 'autostart', P) ?? false
  if (c.errors.length > before) return null
  const s: ScopeConf = { name, cwd, brief: brief as string, group, args, env, acceptFrom, wake: wake as Wake, autostart }
  if (agent !== undefined) s.agent = agent
  if (model !== undefined) s.model = model
  return s
}

export function buildConfig(raw: Record<string, TomlValue>, file: string, home: string): Result {
  const c = new Ctx(file)
  for (const k of Object.keys(raw)) if (!['defaults', 'scope', 'protocol'].includes(k)) c.err(`unknown key ${k}`)
  const sect = (k: string): Table => {
    if (!own(raw, k)) return {}
    if (isTable(raw[k])) return raw[k] as Table
    c.err(`${k} must be a table`)
    return {}
  }
  const base = buildDefaults(c, sect('defaults'), home)
  const scopes: Record<string, ScopeConf> = Object.create(null)
  for (const [name, v] of Object.entries(sect('scope'))) {
    if (!isTable(v)) c.err(`scope.${name} must be a table`)
    else {
      const s = buildScope(c, name, v, base.roots, home)
      if (s) scopes[name] = s
    }
  }
  base.protocol = buildProtocol(c, sect('protocol'), base.roots, home)
  return c.errors.length ? { ok: false, errors: c.errors } : { ok: true, config: { ...base, scopes } }
}

export function loadConfig(text: string | null, file: string, home: string): Result {
  const r = parseToml(text ?? '')
  if (!r.ok) return { ok: false, errors: [{ file, line: r.error.line, message: r.error.message }] }
  return buildConfig(r.value, file, home)
}
