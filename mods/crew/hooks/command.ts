// The /crew slash command: a pure parser plus the runner that maps each form onto spawn, close, lead and the registry.
import { EPHEMERAL, type Config } from './config'
import { close } from './close'
import { doctor } from './doctor'
import { me } from './identity'
import { leadOf, takeLead } from './lead'
import { quote, shellKind } from './quote'
import { isMine, KEY, pausedUntil, type Entry, type Owner } from './registry'
import { NEEDS_CWD, spawn, type SpawnReq } from './spawn'
import { listEntries } from './store'

type Cmd = 'up' | 'spawn' | 'down' | 'ls' | 'lead' | 'doctor'
type Flags = { dryRun?: boolean; all?: boolean; take?: boolean; cwd?: string; brief?: string }
export type Parsed = { cmd: Cmd; scopes: string[]; flags: Flags } | { error: string }

const USAGE = [
  '/crew up [scope|@group...] [--dry-run]',
  '/crew spawn <scope> [--cwd <path>] [--brief <text...>] [--dry-run]',
  '/crew down [scope...|--all]',
  '/crew ls',
  '/crew lead [--take]',
  '/crew doctor',
]
const ALLOWED: Record<Cmd, string[]> = {
  up: ['--dry-run'],
  spawn: ['--cwd', '--brief', '--dry-run'],
  down: ['--all'],
  ls: [],
  lead: ['--take'],
  doctor: [],
}

export function parseCrew(args: string): Parsed {
  const toks = [...args.matchAll(/\S+/g)]
  const usage = `usage:\n${USAGE.join('\n')}`
  if (toks.length === 0) return { error: usage }
  const cmd = toks[0][0] as Cmd
  if (!Object.hasOwn(ALLOWED, cmd)) return { error: `unknown command ${cmd}\n${usage}` }
  const scopes: string[] = []
  const flags: Flags = {}
  for (let i = 1; i < toks.length; i++) {
    const t = toks[i][0]
    if (!t.startsWith('--')) {
      scopes.push(t)
      continue
    }
    if (!ALLOWED[cmd].includes(t)) return { error: `${t} is not a flag of /crew ${cmd}` }
    if (t === '--dry-run') flags.dryRun = true
    else if (t === '--all') flags.all = true
    else if (t === '--take') flags.take = true
    else if (t === '--cwd') {
      const v = toks[i + 1]?.[0]
      if (v === undefined || v.startsWith('--')) return { error: '--cwd needs a value' }
      flags.cwd = v
      i++
    } else if (t === '--brief') {
      const brief = args.slice(toks[i].index! + t.length).trim()
      if (brief === '') return { error: '--brief needs a text' }
      if (brief.endsWith(' --dry-run') || brief === '--dry-run') return { error: 'put flags before --brief' }
      flags.brief = brief
      break
    }
  }
  if (cmd === 'spawn' && scopes.length !== 1) return { error: 'usage: /crew spawn <scope> [--cwd <path>] [--brief <text...>] [--dry-run]' }
  if (['ls', 'lead', 'doctor'].includes(cmd) && scopes.length > 0) return { error: `/crew ${cmd} takes no scope` }
  if (cmd === 'down' && flags.all && scopes.length > 0) return { error: '/crew down: scopes or --all, not both' }
  return { cmd, scopes, flags }
}

// Origins of a command run that is the person typing: the composer, or Remote Control (bridge).
export const USER_ORIGINS: ReadonlySet<string> = new Set(['composer', 'bridge'])

export type Ctx = { cfg: Config | null; cfgError?: string; cfgPath?: string; now: number }

// The caller's scope: the live registry entry it owns. An env var never counts (a child could set it).
export function myScope(owner: Owner, entries: Entry[]): string | undefined {
  return entries.find((e) => e.state === 'live' && isMine(e, owner))?.scope
}

export function labelOf(o: Owner, entries: Entry[]): string {
  return entries.find((e) => e.state === 'live' && isMine(e, o))?.scope ?? `hand-started pid ${o.pid}`
}

export function since(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : `${Math.floor(s / 3600)}h`
}

export function stateOf(e: Entry): string {
  return e.state === 'pending' ? (e.trustWait ? 'waiting for trust' : 'pending') : 'live'
}

export function noteOf(e: Entry, entries: Entry[]): string {
  const notes: string[] = []
  if (e.kind === 'ephemeral' && e.spawnedBy !== 'user' && !entries.some((x) => x.scope === e.spawnedBy && x.state === 'live')) notes.push('no lead')
  if (e.closeRequestedAt !== undefined) notes.push('close requested')
  return notes.join(', ')
}

const bare = (m: string) => m.replace(/^crew: /, '')
const msgOf = (e: unknown) => bare(e instanceof Error ? e.message : String(e))

// The SpawnReq for a configured scope, shared by /crew up|spawn and the crew_spawn tool.
export function durableReq(cfg: Config, scope: string, extraBrief: string | undefined, by: string, spawner: { pid: number; procStart: string } | undefined, via: SpawnReq['via']): SpawnReq {
  const c = cfg.scopes[scope]
  return {
    scope,
    kind: 'durable',
    cwd: c.cwd,
    brief: extraBrief ? (c.brief ? `${c.brief}\n\n${extraBrief}` : extraBrief) : c.brief,
    group: c.group,
    ...(c.agent !== undefined ? { agent: c.agent } : {}),
    ...(c.model !== undefined ? { model: c.model } : {}),
    args: c.args,
    env: c.env,
    spawnedBy: by,
    ...(spawner ? { spawner } : {}),
    via,
  }
}

async function startOne($: any, cfg: Config, scope: string, extraBrief: string | undefined, dryRun: boolean, by: string, spawner: { pid: number; procStart: string } | undefined, now: number): Promise<string> {
  const req = durableReq(cfg, scope, extraBrief, by, spawner, 'command')
  const out = await spawn($, cfg, req, { dryRun, now })
  if (!out.ok) return out.message === `${scope} is already running` ? `${scope}: already running` : `${scope}: ${bare(out.message)}`
  if ('dryRun' in out) return `${scope}: ${quote(shellKind(String((await $.env.get('SHELL')) ?? '')), out.dryRun)} via ${out.backend}`
  if (out.trustWait) return `${scope}: waits for your trust confirmation in its tab`
  return `${scope}: started (${out.backend})${out.note ? `, ${out.note}` : ''}`
}

async function callerOf($: any, entries: Entry[]): Promise<{ owner: Owner; scope?: string } | string> {
  try {
    const owner = await me($)
    return { owner, scope: myScope(owner, entries) }
  } catch (e) {
    return msgOf(e)
  }
}

// `@group` stands for every configured scope of that group; plain names pass through. An unknown group is an error line.
export function expandGroups(cfg: Config, tokens: string[]): { names: string[]; errors: string[] } {
  const names: string[] = []
  const errors: string[] = []
  const groups = [...new Set(Object.values(cfg.scopes).map((s) => s.group))].sort()
  for (const t of tokens) {
    if (!t.startsWith('@')) names.push(t)
    else {
      const members = Object.values(cfg.scopes).filter((s) => s.group === t.slice(1)).map((s) => s.name)
      if (members.length === 0) errors.push(`${t}: unknown group (groups: ${groups.join(', ') || 'none'})`)
      else names.push(...members)
    }
  }
  return { names: [...new Set(names)], errors }
}

async function doUp($: any, cfg: Config, p: { scopes: string[]; flags: Flags }, now: number): Promise<string> {
  const entries = await listEntries($, now)
  const who = await callerOf($, entries)
  const by = typeof who === 'string' ? 'user' : (who.scope ?? 'user')
  const spawner = typeof who === 'string' || who.scope === undefined ? undefined : { pid: who.owner.pid, procStart: who.owner.procStart }
  const ex = p.scopes.length ? expandGroups(cfg, p.scopes) : { names: Object.values(cfg.scopes).filter((s) => s.autostart).map((s) => s.name), errors: [] }
  const names = ex.names
  if (names.length === 0 && ex.errors.length === 0) return 'no scope with autostart in crew.toml'
  const lines: string[] = [...ex.errors]
  for (const n of names) {
    if (!Object.hasOwn(cfg.scopes, n)) lines.push(`${n}: unknown scope`)
    else lines.push(await startOne($, cfg, n, undefined, p.flags.dryRun === true, by, spawner, now))
  }
  return lines.join('\n')
}

async function doSpawn($: any, cfg: Config, name: string, f: Flags, now: number): Promise<string> {
  const entries = await listEntries($, now)
  const who = await callerOf($, entries)
  const by = typeof who === 'string' ? 'user' : (who.scope ?? 'user')
  const spawner = typeof who === 'string' || who.scope === undefined ? undefined : { pid: who.owner.pid, procStart: who.owner.procStart }
  if (Object.hasOwn(cfg.scopes, name)) {
    if (f.cwd !== undefined) return `${name}: --cwd only applies to ephemeral scopes, a configured scope takes its cwd from crew.toml`
    return startOne($, cfg, name, f.brief, f.dryRun === true, by, spawner, now)
  }
  if (!EPHEMERAL.test(name)) return `${name}: unknown scope (ephemeral names start with x-)`
  if (typeof who === 'string') return `${name}: ${who}`
  const lead = await leadOf($, now)
  if (!lead || !isMine(lead, who.owner)) return `${name}: only the lead can start ephemeral sessions (run /crew lead --take)`
  if (f.cwd === undefined && cfg.scratch === undefined) return `${name}: ${NEEDS_CWD}`
  if (f.brief === undefined) return `${name}: an ephemeral session needs --brief`
  const out = await spawn(
    $, cfg,
    { scope: name, kind: 'ephemeral', cwd: f.cwd ?? cfg.scratch!, ...(f.cwd === undefined ? { scratch: true } : {}), brief: f.brief, group: 'x', args: [], env: {}, spawnedBy: by, ...(spawner ? { spawner } : {}), via: 'command' },
    { dryRun: f.dryRun === true, now },
  )
  if (!out.ok) return `${name}: ${bare(out.message)}`
  if ('dryRun' in out) return `${name}: ${quote(shellKind(String((await $.env.get('SHELL')) ?? '')), out.dryRun)} via ${out.backend}`
  return out.trustWait ? `${name}: waits for your trust confirmation in its tab` : `${name}: started (${out.backend})`
}

// A closed scope starts clean: the pairs it was part of are forgotten.
async function clearPairs($: any, scope: string): Promise<void> {
  try {
    const keys: string[] = (await $.store.keys()).filter((k: string) => k.startsWith(KEY.pairPrefix))
    for (const k of keys) {
      const [from, to] = k.slice(KEY.pairPrefix.length).split(':')
      if (from === scope || to === scope) await $.store.delete(k)
    }
  } catch (e) {
    await $.ui.log(`crew: could not clear the pairs of ${scope} (${msgOf(e)})`)
  }
}

async function pausedPairs($: any, cfg: Config, now: number): Promise<string[]> {
  const keys: string[] = (await $.store.keys()).filter((k: string) => k.startsWith(KEY.pairPrefix))
  const out: string[] = []
  for (const k of keys.sort()) {
    const until = pausedUntil(await $.store.get(k), now, cfg.pairLimit)
    if (until !== null) out.push(`${k.slice(KEY.pairPrefix.length).replace(':', ' -> ')} (resumes in ${since(until - now)})`)
  }
  return out
}

const TWO_PHASE = 'close is two-phase: this run asks each session to exit, run it again after 30 s to force (SIGTERM).'

async function doDown($: any, cfg: Config, p: { scopes: string[]; flags: Flags }, now: number): Promise<string> {
  const entries = await listEntries($, now)
  const who = await callerOf($, entries)
  const mine = typeof who === 'string' ? undefined : who.scope
  let names = [...new Set(p.scopes)]
  if (p.flags.all) {
    if (mine !== undefined) return '/crew down --all must run from a session crew did not start'
    const lead = await leadOf($, now)
    const isLeadEntry = (e: Entry) => !!lead && isMine(e, lead.owner)
    const rest = entries.filter((e) => e.scope !== mine)
    names = [
      ...rest.filter((e) => e.kind === 'ephemeral' && !isLeadEntry(e)),
      ...rest.filter((e) => e.kind === 'durable' && !isLeadEntry(e)),
      ...rest.filter(isLeadEntry),
    ].map((e) => e.scope)
    if (names.length === 0) return 'nothing to close'
  } else if (names.length === 0) return 'usage: /crew down <scope...> | --all'
  const lines: string[] = []
  for (const n of names) {
    if (n === mine) lines.push(`${n}: this is your own session, not closing it`)
    else {
      try {
        lines.push(`${n}: ${bare((await close($, n, { kind: 'user' }, { now, command: cfg.command[0] })).message)}`)
      } catch (e) {
        lines.push(`${n}: ${msgOf(e)}`)
      }
      await clearPairs($, n)
    }
  }
  return `${lines.join('\n')}\n${TWO_PHASE}`
}

export async function lsRows($: any, cfg: Config, now: number): Promise<{ header: string; entries: Entry[]; rows: string[][] }> {
  const entries = await listEntries($, now)
  const lead = await leadOf($, now)
  const header = `lead: ${lead ? labelOf(lead.owner, entries) : 'none'} | ${entries.length}/${cfg.maxSessions} sessions`
  const rows = entries.map((e) => [e.scope, stateOf(e), e.backend || '-', e.group, since(now - (e.startedAt ?? e.pendingSince)), noteOf(e, entries)])
  return { header, entries, rows }
}

async function doLs($: any, cfg: Config, now: number): Promise<string> {
  const { header, rows } = await lsRows($, cfg, now)
  const paused = await pausedPairs($, cfg, now)
  if (rows.length === 0 && paused.length === 0) return 'no crew sessions'
  const table = [['scope', 'state', 'backend', 'group', 'since', 'note'], ...rows]
  const block = paused.length ? ['paused pairs:', ...paused.map((x) => `  ${x}`)] : []
  return [header, ...(rows.length ? table.map((r) => r.join(' | ').trimEnd()) : []), ...block].join('\n')
}

async function doLead($: any, take: boolean, now: number): Promise<string> {
  const entries = await listEntries($, now)
  let owner: Owner
  try {
    owner = await me($)
  } catch (e) {
    return msgOf(e)
  }
  if (take) {
    const r = await takeLead($, owner, true, now)
    if (!r.ok) return `lead: ${labelOf(r.holder, entries)} (could not take it)`
    return r.previous ? `you are now the lead (was ${labelOf(r.previous, entries)})` : 'you are the lead'
  }
  const cur = await leadOf($, now)
  if (cur) return isMine(cur, owner) ? 'you are the lead' : `lead: ${labelOf(cur.owner, entries)} (run /crew lead --take to take it)`
  const r = await takeLead($, owner, false, now)
  return r.ok ? 'no lead was set: you are now the lead' : `lead: ${labelOf(r.holder, entries)}`
}

export async function runCrew($: any, args: string, ctx: Ctx): Promise<{ text: string }> {
  const p = parseCrew(args)
  if ('error' in p) return { text: p.error }
  if (p.cmd === 'doctor') return doctor($, { cfg: ctx.cfg, cfgError: ctx.cfgError, cfgPath: ctx.cfgPath ?? 'crew.toml', now: ctx.now })
  const cfg = ctx.cfg
  if (cfg === null) return { text: ctx.cfgError ? 'crew.toml has errors, run /crew doctor' : 'no crew.toml found, run /crew doctor' }
  try {
    if (p.cmd === 'up') return { text: await doUp($, cfg, p, ctx.now) }
    if (p.cmd === 'spawn') return { text: await doSpawn($, cfg, p.scopes[0], p.flags, ctx.now) }
    if (p.cmd === 'down') return { text: await doDown($, cfg, p, ctx.now) }
    if (p.cmd === 'ls') return { text: await doLs($, cfg, ctx.now) }
    return { text: await doLead($, p.flags.take === true, ctx.now) }
  } catch (e) {
    return { text: msgOf(e) }
  }
}
