// The model-facing tools: crew_spawn, crew_close, crew_list. Strict input checks; registry text comes back inside <data>.
import { close } from './close'
import { durableReq, expandGroups, lsRows, myScope } from './command'
import { EPHEMERAL, SLUG, type Config } from './config'
import { directoryRows, leadState, reachable } from './directory'
import { me } from './identity'
import { leadOf } from './lead'
import { isMine, type Owner } from './registry'
import { NEEDS_CWD, spawn } from './spawn'
import { listEntries } from './store'

type Out = { text: string; isError?: boolean }
type Ctx = { cfg: Config | null; now: number }

export const TOOLS: { name: string; description: string; inputSchema: object }[] = [
  {
    name: 'crew_spawn',
    description:
      'Lead only. Start a crew session. `@group` starts every configured scope of that group. A configured scope (see "configured" in crew_list) is started by name alone, with an optional brief appended to its configured one; its cwd, agent and model come from crew.toml and cannot be set here. An ephemeral session (scope name starting with x-) needs a brief, handed to the new session as its first prompt, and a cwd: a trusted git checkout under the configured roots. Without cwd it runs in the scratch folder when crew.toml sets `[defaults] scratch` (a plain trusted folder, for research-only work), else the call is refused.',
    inputSchema: {
      type: 'object',
      properties: {
        scope: { type: 'string', description: 'a configured scope name, @<group>, or an ephemeral name x-<slug>', maxLength: 32 },
        cwd: { type: 'string', description: 'x- names only (forbidden for configured scopes): absolute path of a git checkout; optional when crew.toml sets a scratch folder', maxLength: 4096 },
        brief: { type: 'string', description: 'required for x- names (first prompt of the new session); optional for configured scopes (appended to the configured brief)', maxLength: 8000 },
        agent: { type: 'string', description: 'x- names only' },
        model: { type: 'string', description: 'x- names only' },
      },
      required: ['scope'],
      additionalProperties: false,
    },
  },
  {
    name: 'crew_close',
    description: 'Ask a crew session to exit (the lead may close any, others only the ephemeral sessions they started). A second call after 30 s forces it.',
    inputSchema: { type: 'object', properties: { scope: { type: 'string', maxLength: 32 } }, required: ['scope'], additionalProperties: false },
  },
  {
    name: 'crew_list',
    description: 'List the crew sessions. The lead sees everything (lead, count, cap, sessions, configured scopes); any other crew session sees the lead and the scopes with state, group and first line of the brief.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
]

const err = (m: string): Out => ({ text: `crew: ${m}`, isError: true })
const wrap = (s: string) => `<data>${s}</data>`

// Returns the validated string fields, or an error text.
function fields(input: unknown, allowed: string[], required: string[], max: Record<string, number>): Record<string, string> | string {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return 'input must be an object'
  const o = input as Record<string, unknown>
  for (const k of Object.keys(o)) if (!allowed.includes(k)) return `unexpected field ${JSON.stringify(k.slice(0, 40))}`
  const out: Record<string, string> = {}
  for (const k of allowed) {
    const v = o[k]
    if (v === undefined) {
      if (required.includes(k)) return `${k} is required`
      continue
    }
    if (typeof v !== 'string' || v === '') return `${k} must be a non-empty string`
    if (v.length > (max[k] ?? 200)) return `${k} is too long (max ${max[k] ?? 200})`
    out[k] = v
  }
  return out
}

async function toolSpawn($: any, input: unknown, ctx: Ctx & { cfg: Config }): Promise<Out> {
  const f = fields(input, ['scope', 'cwd', 'brief', 'agent', 'model'], ['scope'], { scope: 32, cwd: 4096, brief: 8000 })
  if (typeof f === 'string') return err(f)
  const isGroup = f.scope.startsWith('@')
  const configured = Object.hasOwn(ctx.cfg.scopes, f.scope)
  if (isGroup) {
    if (Object.keys(f).length > 1) return err('a @group start takes the group alone, no cwd, brief, agent or model')
  } else if (configured) {
    if (f.cwd !== undefined || f.agent !== undefined || f.model !== undefined) return err(`${f.scope} is configured in crew.toml: cwd, agent and model come from there`)
  } else if (!EPHEMERAL.test(f.scope)) {
    return err(`unknown scope ${f.scope} (configured: ${Object.keys(ctx.cfg.scopes).join(', ')}; ephemeral names start with x-)`)
  } else {
    if (f.cwd === undefined && ctx.cfg.scratch === undefined) return err(NEEDS_CWD)
    if (f.brief === undefined) return err('brief is required')
    if (f.cwd !== undefined && !f.cwd.startsWith('/')) return err('cwd must be an absolute path')
  }
  let owner: Owner
  try {
    owner = await me($)
  } catch (e) {
    return err(e instanceof Error ? e.message.replace(/^crew: /, '') : String(e))
  }
  const lead = await leadOf($, ctx.now)
  if (!lead || !isMine(lead, owner)) return err('only the lead can start sessions')
  const entries = await listEntries($, ctx.now)
  const mine = myScope(owner, entries)
  if (isGroup) {
    const ex = expandGroups(ctx.cfg, [f.scope])
    if (ex.errors.length) return err(wrap(ex.errors[0]))
    const spawner = mine !== undefined ? { pid: owner.pid, procStart: owner.procStart } : undefined
    const lines: string[] = []
    let started = 0
    for (const n of ex.names) {
      const r = await spawn($, ctx.cfg, durableReq(ctx.cfg, n, undefined, mine ?? 'user', spawner, 'tool'), { dryRun: false, now: ctx.now })
      if (!r.ok) lines.push(`${n}: ${r.message}`)
      else if ('dryRun' in r) lines.push(`${n}: unexpected dry run`)
      else (started++, lines.push(`${n}: started (${r.backend})${r.trustWait ? ', waiting for trust confirmation in its tab' : ''}`))
    }
    return started === 0 ? err(wrap(lines.join('\n'))) : { text: wrap(lines.join('\n')) }
  }
  if (configured) {
    const spawner = mine !== undefined ? { pid: owner.pid, procStart: owner.procStart } : undefined
    const r = await spawn($, ctx.cfg, durableReq(ctx.cfg, f.scope, f.brief, mine ?? 'user', spawner, 'tool'), { dryRun: false, now: ctx.now })
    if (!r.ok) return err(wrap(r.message))
    if ('dryRun' in r) return err('unexpected dry run')
    return { text: `${wrap(f.scope)} started (${r.backend})${r.trustWait ? ', waiting for trust confirmation in its tab' : ''}` }
  }
  for (const [k, v] of [['agent', f.agent], ['model', f.model]] as const) {
    if (v !== undefined && !Object.values(ctx.cfg.scopes).some((s) => s[k] === v)) return err(`${k} ${JSON.stringify(v)} is not used by any configured scope`)
  }
  const out = await spawn(
    $, ctx.cfg,
    {
      scope: f.scope, kind: 'ephemeral', cwd: f.cwd ?? ctx.cfg.scratch!, ...(f.cwd === undefined ? { scratch: true } : {}), brief: f.brief!, group: 'x',
      ...(f.agent !== undefined ? { agent: f.agent } : {}), ...(f.model !== undefined ? { model: f.model } : {}),
      args: [], env: {}, spawnedBy: mine ?? 'user', ...(mine !== undefined ? { spawner: { pid: owner.pid, procStart: owner.procStart } } : {}), via: 'tool',
    },
    { dryRun: false, now: ctx.now },
  )
  if (!out.ok) return err(wrap(out.message))
  if ('dryRun' in out) return err('unexpected dry run')
  return { text: `${wrap(f.scope)} started (${out.backend})${out.trustWait ? ', waiting for trust confirmation in its tab' : ''}` }
}

async function toolClose($: any, input: unknown, ctx: Ctx): Promise<Out> {
  const f = fields(input, ['scope'], ['scope'], { scope: 32 })
  if (typeof f === 'string') return err(f)
  if (!SLUG.test(f.scope) && !EPHEMERAL.test(f.scope)) return err('invalid scope name')
  let owner: Owner
  try {
    owner = await me($)
  } catch (e) {
    return err(e instanceof Error ? e.message.replace(/^crew: /, '') : String(e))
  }
  const entries = await listEntries($, ctx.now)
  const scope = myScope(owner, entries)
  if (scope === f.scope) return err('cannot close your own session')
  const lead = await leadOf($, ctx.now)
  const isLead = !!lead && isMine(lead, owner)
  const r = await close($, f.scope, { kind: 'session', owner, isLead, ...(scope !== undefined ? { scope } : {}) }, { now: ctx.now, command: ctx.cfg.command[0] })
  return r.ok ? { text: wrap(r.message) } : err(wrap(r.message))
}

async function toolList($: any, ctx: Ctx & { cfg: Config }): Promise<Out> {
  let owner: Owner
  try {
    owner = await me($)
  } catch (e) {
    return err(e instanceof Error ? e.message.replace(/^crew: /, '') : String(e))
  }
  const entries = await listEntries($, ctx.now)
  const lead = await leadOf($, ctx.now)
  if (!(lead && isMine(lead, owner))) {
    if (myScope(owner, entries) === undefined) return err('only crew sessions can list the crew')
    const scopes = reachable(directoryRows(entries, ctx.cfg, ctx.now), { scope: myScope(owner, entries) ?? null, isLead: false }, ctx.cfg).map((r) => ({ scope: r.name, state: r.state, group: r.group, ...(r.brief ? { brief: r.brief } : {}) }))
    return { text: wrap(JSON.stringify({ lead: leadState(lead), scopes })) }
  }
  const { rows, header } = await lsRows($, ctx.cfg, ctx.now)
  const leadLabel = header.slice('lead: '.length).split(' | ')[0]
  const sessions = rows.map((r) => ({ scope: r[0], state: r[1], backend: r[2], group: r[3], since: r[4], note: r[5] }))
  const configured = Object.values(ctx.cfg.scopes).map((s) => ({ scope: s.name, group: s.group, running: entries.some((e) => e.scope === s.name) }))
  return { text: wrap(JSON.stringify({ lead: leadLabel, active: entries.length, max: ctx.cfg.maxSessions, sessions, configured })) }
}

export async function runTool($: any, name: string, input: unknown, ctx: Ctx): Promise<Out> {
  if (!TOOLS.some((t) => t.name === name)) return err(`unknown tool ${JSON.stringify(name.slice(0, 40))}`)
  if (ctx.cfg === null) return err('no valid crew.toml, ask the user to run /crew doctor')
  const c = { cfg: ctx.cfg, now: ctx.now }
  try {
    if (name === 'crew_spawn') return await toolSpawn($, input, c)
    if (name === 'crew_close') return await toolClose($, input, c)
    const f = fields(input ?? {}, [], [], {})
    return typeof f === 'string' ? err(f) : await toolList($, c)
  } catch (e) {
    return err(e instanceof Error ? e.message.replace(/^crew: /, '') : String(e))
  }
}
