// crew: launch and manage Claude Code sessions by scope. Wires the lifecycle, the /crew command and the tools.
import type { Register } from 'claude-code'

import { runCrew, USER_ORIGINS } from './command'
import { loadConfig, type Config } from './config'
import { noteTurn, touchIdle } from './idle'
import { onSessionEnd, onSessionStart } from './lifecycle'
import { onSend } from './route'
import { armTicker, refreshStatus, stopTicker } from './status'
import { runTool, TOOLS } from './tools'

type Loaded = { cfg: Config | null; cfgError?: string; cfgPath: string; now: number }

const PREFIX = 'mcp__crew__'

// The config is read again at each command and tool call, so an edit is live without a restart.
// A missing file means defaults; a file that does not parse leaves cfg null with the errors as text.
async function loadCrew($: any): Promise<Loaded> {
  let now = Date.now()
  let path = 'crew.toml'
  try {
    now = Number(await $.clock.now())
    const home = String((await $.env.get('HOME')) ?? '')
    const xdg = await $.env.get('XDG_CONFIG_HOME')
    path = (await $.env.get('CLAUDE_CREW_CONFIG')) || `${xdg ? String(xdg) : `${home}/.config`}/claude-crew/crew.toml`
    let text: string | null = null
    try {
      text = String(await $.fs.read(path))
    } catch {
      text = null // unreadable or missing: defaults
    }
    const r = loadConfig(text, path, home)
    if (r.ok) return { cfg: r.config, cfgPath: path, now }
    return { cfg: null, cfgError: r.errors.map((x) => `${x.file}:${x.line}: ${x.message}`).join('\n'), cfgPath: path, now }
  } catch (e) {
    return { cfg: null, cfgError: e instanceof Error ? e.message : String(e), cfgPath: path, now }
  }
}

async function logQuiet($: any, text: string): Promise<void> {
  try {
    await $.ui.log(text)
  } catch {
    // a log that fails is not worth a second failure
  }
}

// The registrations are started together and never awaited: a slow one (the engine holds a register while it waits for
// the tool to show in the session, which never happens when an agent filters it out) must not hold session.start.
function registerAll($: any): Promise<unknown>[] {
  const note = (what: string) => (err: unknown) => logQuiet($, `crew: ${what} not registered (${err instanceof Error ? err.message : err})`)
  return [
    $.command.register({ name: 'crew', description: 'Launch and manage Claude Code sessions by scope', argumentHint: '[up|spawn|down|ls|lead|doctor] ...' }).catch(note('command')),
    ...TOOLS.map((t) =>
      $.tool.register({ name: t.name, description: t.description, inputSchema: t.inputSchema, ...(t.name === 'crew_list' ? { isReadOnly: true } : {}) }).catch(note(`tool ${t.name}`)),
    ),
  ]
}

async function startHook($: any, e: any, next: any): Promise<unknown> {
  const result = await next(e)
  try {
    const c = await loadCrew($)
    await onSessionStart($, e, c.cfg, c.now)
    if (e.isInteractive !== false) {
      armTicker($, async () => (await loadCrew($)).cfg)
      await touchIdle($)
    }
  } catch (err) {
    await logQuiet($, `crew: session start failed (${err instanceof Error ? err.message : err})`)
  }
  await refreshStatus($)
  registerAll($)
  return result
}

async function endHook($: any, e: any, next: any): Promise<unknown> {
  try {
    await onSessionEnd($, e, Number(await $.clock.now()))
  } catch (err) {
    await logQuiet($, `crew: session end failed (${err instanceof Error ? err.message : err})`)
  }
  stopTicker()
  return next(e)
}

export async function commandHook($: any, e: any): Promise<{ text: string }> {
  const kind = e?.origin?.kind
  if (typeof kind !== 'string' || !USER_ORIGINS.has(kind)) return { text: '/crew runs only when you type it; sessions use the crew_* tools' }
  try {
    const c = await loadCrew($)
    return await runCrew($, String(e.args ?? ''), c)
  } catch (err) {
    return { text: `${err instanceof Error ? err.message : err}` }
  } finally {
    await refreshStatus($)
  }
}

// The tool's own arguments only: the event also carries the call envelope.
function argsOf(name: string, e: any): Record<string, unknown> {
  const props = Object.keys(((TOOLS.find((t) => t.name === name)?.inputSchema as any)?.properties ?? {}) as object)
  const out: Record<string, unknown> = {}
  for (const k of props) if (e[k] !== undefined) out[k] = e[k]
  return out
}

async function toolHook($: any, e: any, next: any): Promise<unknown> {
  const tool = String(e.tool ?? '')
  if (!tool.startsWith(PREFIX)) return next(e)
  const name = tool.slice(PREFIX.length)
  try {
    const c = await loadCrew($)
    const r = await runTool($, name, argsOf(name, e), c)
    // No error flag a hook may set: a deny reaches the model as an error result.
    return r.isError ? { deny: r.text } : { result: r.text }
  } catch (err) {
    return { deny: `crew: ${err instanceof Error ? err.message : err}` }
  } finally {
    await refreshStatus($)
  }
}

// A routing hook never throws and never calls next twice: on any error the original event goes on untouched.
export async function sendHook($: any, e: any, next: any): Promise<unknown> {
  let p: Promise<unknown> | undefined
  const once = (x: any) => (p ??= Promise.resolve(next(x)))
  try {
    const c = await loadCrew($)
    return await onSend($, e, once, { cfg: c.cfg, now: c.now, ...(c.cfgError ? { cfgError: c.cfgError } : {}) })
  } catch (err) {
    await logQuiet($, `crew: send routing failed (${err instanceof Error ? err.message : err})`)
    return once(e)
  }
}

// Activity only: the event always goes on untouched, whatever happens here.
async function turnHook($: any, kind: 'start' | 'complete', e: any, next: any): Promise<unknown> {
  await noteTurn($, kind, e)
  return next(e)
}

export const register: Register = (on) => {
  on('session.start', (($: any, e: any, next: any) => startHook($, e, next)) as any)
  on('session.end', (($: any, e: any, next: any) => endHook($, e, next)) as any)
  on('session.send', (($: any, e: any, next: any) => sendHook($, e, next)) as any)
  on('turn.start', (($: any, e: any, next: any) => turnHook($, 'start', e, next)) as any)
  on('turn.complete', (($: any, e: any, next: any) => turnHook($, 'complete', e, next)) as any)
  on('command.run', { command: 'crew' }, (($: any, e: any) => commandHook($, e)) as any)
  // Names spelled out as literals: a static read sees exactly which tools are hooked.
  on('tool.run', { tool: 'mcp__crew__crew_spawn' }, (($: any, e: any, next: any) => toolHook($, e, next)) as any)
  on('tool.run', { tool: 'mcp__crew__crew_close' }, (($: any, e: any, next: any) => toolHook($, e, next)) as any)
  on('tool.run', { tool: 'mcp__crew__crew_list' }, (($: any, e: any, next: any) => toolHook($, e, next)) as any)
}
