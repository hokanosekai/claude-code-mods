// /crew doctor: one report of what crew sees (config, backends, claude, trust, lead, settings) and what to fix.
import { BACKENDS } from './backends'
import { execOf } from './backends/exec'
import { DEFAULTS, type Config } from './config'
import { configDir, sessionFile } from './identity'
import { leadOf } from './lead'
import { detect, isTrusted, resolveClaude } from './spawn'
import { isMine } from './registry'
import { listEntries } from './store'

type Ctx = { cfg: Config | null; cfgError?: string; cfgPath: string; now: number }

const INBOUND_HINT = 'add "crossSessionInbound": "accept" to ~/.claude/settings.json so peers reach a hand-started session'
const KITTY_HINT = 'add `allow_remote_control socket-only` and `listen_on unix:@kitty-{kitty_pid}` to kitty.conf'
const msgOf = (e: unknown) => (e instanceof Error ? e.message : String(e))

export async function doctor($: any, ctx: Ctx): Promise<{ text: string }> {
  const out: string[] = []
  const cfg: Config = ctx.cfg ?? { ...DEFAULTS, roots: [], scopes: {} }

  if (ctx.cfg) out.push(`config: ${ctx.cfgPath} ok (${Object.keys(ctx.cfg.scopes).length} scopes)`)
  else if (ctx.cfgError) out.push(`config: ${ctx.cfgPath} has errors:`, ...ctx.cfgError.split('\n').map((l) => `  ${l}`))
  else out.push(`config: ${ctx.cfgPath} not found, defaults in use`)

  const exec = await execOf($)
  let chosen = 'none'
  let kittyFailed = false
  let kittyListed = false
  try {
    const { list, env } = await detect($, cfg, exec)
    out.push(`candidates: ${list.length ? list.join(', ') : 'none'}`)
    for (const id of list) {
      let ok = false
      try {
        ok = await BACKENDS[id].probe(exec, env)
      } catch {
        ok = false
      }
      out.push(`  ${id}: ${ok ? 'ok' : 'probe failed'}`)
      if (ok && chosen === 'none') chosen = id
      if (id === 'kitty') {
        kittyListed = true
        kittyFailed = !ok
      }
    }
  } catch (e) {
    out.push(`candidates: detection failed (${msgOf(e)})`)
  }
  out.push(`backend: ${chosen}`)
  if (kittyListed && kittyFailed) out.push(`hint: ${KITTY_HINT}`)

  try {
    out.push(`claude: ${await resolveClaude($, cfg)}`)
  } catch (e) {
    out.push(`claude: ${msgOf(e)}`)
  }

  const dir = await $.env.get('CLAUDE_CONFIG_DIR')
  out.push(`CLAUDE_CONFIG_DIR: ${dir || '(unset, ~/.claude)'} (the registry is per config dir)`)

  const entries = await listEntries($, ctx.now)
  const lead = await leadOf($, ctx.now)
  out.push(`lead: ${lead ? (entries.find((e) => e.state === 'live' && isMine(e, lead.owner))?.scope ?? `hand-started pid ${lead.owner.pid}`) : 'none'}`)
  out.push(`sessions: ${entries.length}/${cfg.maxSessions}`)

  for (const s of Object.values(cfg.scopes)) {
    if (!(await isTrusted($, s.cwd))) out.push(`scope ${s.name}: open claude once in ${s.cwd} (folder not trusted yet)`)
  }

  let inbound: unknown
  try {
    inbound = await $.settings.read({ key: 'crossSessionInbound' })
  } catch {
    inbound = undefined
  }
  out.push(inbound === 'accept' ? 'crossSessionInbound: accept' : `crossSessionInbound: ${inbound === undefined ? 'not set or unreadable' : String(inbound)}, ${INBOUND_HINT}`)

  try {
    const pid = Number(String((await $.process.hookEnv()).CLAUDE_PID ?? ''))
    if (Number.isInteger(pid) && pid > 0 && (await sessionFile($, pid)) === null) {
      await configDir($)
      out.push('warning: engine session file not readable: crew identity falls back to ps')
    }
  } catch {
    // no hook env here: nothing to check
  }
  return { text: out.join('\n') }
}
