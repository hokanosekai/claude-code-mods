// The model-facing tools: crew_spawn, crew_close, crew_list. Strict input checks; registry text comes back inside <data>.
import { close } from './close'
import { lsRows, myScope } from './command'
import { EPHEMERAL, SLUG, type Config } from './config'
import { me } from './identity'
import { leadOf } from './lead'
import { isMine, type Owner } from './registry'
import { spawn } from './spawn'
import { listEntries } from './store'

type Out = { text: string; isError?: boolean }
type Ctx = { cfg: Config | null; now: number }

export const TOOLS: { name: string; description: string; inputSchema: object }[] = [
  {
    name: 'crew_spawn',
    description:
      'Lead only. Start an ephemeral crew session (scope name starting with x-) in a trusted git checkout under the configured roots. The brief is handed to the new session as its first prompt.',
    inputSchema: {
      type: 'object',
      properties: {
        scope: { type: 'string', description: 'ephemeral scope name, x-<slug>', maxLength: 32 },
        cwd: { type: 'string', description: 'absolute path of a git checkout', maxLength: 4096 },
        brief: { type: 'string', description: 'first prompt of the new session', maxLength: 8000 },
        agent: { type: 'string' },
        model: { type: 'string' },
      },
      required: ['scope', 'cwd', 'brief'],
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
    description: 'List the crew sessions, the lead and the session cap.',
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
  const f = fields(input, ['scope', 'cwd', 'brief', 'agent', 'model'], ['scope', 'cwd', 'brief'], { scope: 32, cwd: 4096, brief: 8000 })
  if (typeof f === 'string') return err(f)
  if (!EPHEMERAL.test(f.scope)) return err('only ephemeral scopes (x-<slug>) can be started by tool, durable ones are started by the user with /crew up')
  if (!f.cwd.startsWith('/')) return err('cwd must be an absolute path')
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
  for (const [k, v] of [['agent', f.agent], ['model', f.model]] as const) {
    if (v !== undefined && !Object.values(ctx.cfg.scopes).some((s) => s[k] === v)) return err(`${k} ${JSON.stringify(v)} is not used by any configured scope`)
  }
  const out = await spawn(
    $, ctx.cfg,
    {
      scope: f.scope, kind: 'ephemeral', cwd: f.cwd, brief: f.brief, group: 'x',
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
  const { entries, rows, header } = await lsRows($, ctx.cfg, ctx.now)
  const lead = header.slice('lead: '.length).split(' | ')[0]
  const sessions = rows.map((r) => ({ scope: r[0], state: r[1], backend: r[2], group: r[3], since: r[4], note: r[5] }))
  return { text: wrap(JSON.stringify({ lead, active: entries.length, max: ctx.cfg.maxSessions, sessions })) }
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
