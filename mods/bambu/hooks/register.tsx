// bambu: live status of a Bambu Lab printer on the LAN.
import type { EngineInterface, PluginOptions, Register } from 'claude-code'

import { ensureHelper, verifier } from './bootstrap'
import { answer } from './command'
import { type Launch, supervise } from './helper'
import { rpcAttach, rpcDetach, rpcLiveToken, rpcOnResult } from './rpc'
import { PRINTER_ID, asModel } from './model'
import { PANE_ID, onPaneRender } from './panel'
import { HELPER } from './pinned'
import type { HelperEvent } from './proto'
import { clean, mask } from './sanitize'
import { armTicker, markStale, newGeneration, printer, putPrinter, readHelper, refreshStatus, setHelper } from './state'
import { EXPOSED, PREFIX, registerTools, runTool, toolCheck } from './tools'
import type { ToolName } from './tools'

type Config = { host: string; serial: string; accessCode: string; model: string; helperPath: string }

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
const configOf = (o: PluginOptions): Config => ({
  host: str(o.host), serial: str(o.serial), accessCode: str(o.access_code), model: str(o.model), helperPath: str(o.helper_path),
})

// Resolves the binary to run: helper_path (not hashed), or the pinned release downloaded and hash-checked.
async function resolveHelper($: EngineInterface, cfg: Config): Promise<{ path: string; verify: () => Promise<boolean> } | { error: string }> {
  const r = await ensureHelper($, cfg.helperPath, HELPER)
  return r.ok ? { path: r.path, verify: verifier($, r) } : { error: r.reason }
}

export async function onEvent($: EngineInterface, ev: HelperEvent, secrets: readonly string[]): Promise<void> {
  if (ev.t === 'state' && ev.state.id === PRINTER_ID) await putPrinter($, ev.state)
  else if (ev.t === 'log' && ev.level !== 'info') $.ui.log(`bambu-helper: ${clean(mask(ev.msg, secrets), 300)}`, { to: 'debug' })
  else if (ev.t === 'res') rpcOnResult(ev)
}

// Ends the live helper child, if any: closing its stdin makes it exit, the signal is the backstop. A reload
// that leaves this module untouched does not run session.start again, so a stale child is stopped here, by
// the next boot or by /bambu restart, never by the engine.
export async function stopHelper($: EngineInterface): Promise<void> {
  const token = rpcLiveToken()
  if (token === null) return
  rpcDetach()
  try { await $.process.end({ token }) } catch {}
  try { await $.process.signal({ token, signal: 'SIGTERM' }) } catch {}
}

export async function boot($: EngineInterface, cfg: Config): Promise<void> {
  const isCurrent = await newGeneration($)
  await stopHelper($) // a child an older boot left running is not ours: never two helpers on one printer
  if (!cfg.host || !cfg.serial || !cfg.accessCode) {
    await setHelper($, { phase: 'unconfigured', detail: null })
    return
  }
  await setHelper($, { phase: 'installing', detail: null })
  const bin = await resolveHelper($, cfg)
  if ('error' in bin) {
    await setHelper($, { phase: 'failed', detail: bin.error })
    return
  }
  const launch: Launch = {
    argv: [bin.path, 'run'],
    env: {
      BAMBU_HOST: cfg.host,
      BAMBU_SERIAL: cfg.serial,
      BAMBU_ACCESS_CODE: cfg.accessCode,
      BAMBU_MODEL: asModel(cfg.model),
      BAMBU_ID: PRINTER_ID,
    },
  }
  const secrets = [cfg.serial, cfg.accessCode]
  await supervise($, launch, secrets, {
    isCurrent,
    verify: bin.verify,
    onPhase: async (phase, detail) => {
      if (!(await isCurrent())) return
      await setHelper($, phase === 'running' ? { phase, version: detail, detail: null } : { phase, detail })
    },
    onEvent: ev => onEvent($, ev, secrets),
  }, { onOpen: rpcAttach, onClose: rpcDetach })
}

export async function runToolHook($: EngineInterface, e: { tool: string }, next: (e: any) => unknown): Promise<unknown> {
  if (!EXPOSED.has(e.tool)) return next(e)
  try {
    const [p, h, now] = await Promise.all([printer($), readHelper($), $.clock.now()])
    return runTool(e.tool.slice(PREFIX.length) as ToolName, p, h, now)
  } catch {
    return { result: 'bambu: erreur interne' }
  }
}

export async function onCommand($: EngineInterface, e: { args?: string }, cfg?: Config): Promise<{ text: string }> {
  try {
    const sub = (e.args ?? '').trim().toLowerCase().split(/\s+/)[0] || 'panel'
    if (sub === 'restart') {
      if (!cfg) return { text: 'bambu : redémarrage indisponible' }
      void boot($, cfg).catch(() => {})
      return { text: 'Helper en cours de redémarrage.' }
    }
    const [p, h, now] = await Promise.all([printer($), readHelper($), $.clock.now()])
    if (sub === 'panel') {
      try {
        const opened = await $.ui.open({ id: PANE_ID, title: 'Bambu' })
        if (opened.isPlaced) return { text: 'Panneau Bambu ouvert.' }
      } catch {}
      return { text: answer('status', p, h, now) }
    }
    return { text: answer(sub, p, h, now) }
  } catch {
    return { text: 'bambu : erreur interne' }
  }
}

export const register: Register = (on, options) => {
  const cfg = configOf(options)

  on('session.start', async ($, e, next) => {
    const result = await next(e)
    try { await registerTools($) } catch {}
    try {
      await $.command.register({ name: 'bambu', description: 'Imprimante Bambu : statut, AMS, panneau', argumentHint: '[status|ams|panel|restart]' })
    } catch {}
    try { await markStale($) } catch {}
    try { await refreshStatus($) } catch {}
    try { armTicker($) } catch {}
    void boot($, cfg).catch(async () => setHelper($, { phase: 'failed', detail: 'erreur interne au démarrage' }).catch(() => {}))
    return result
  })

  on('command.run', { command: 'bambu' }, ($, e) => onCommand($, e, cfg))

  on('tool.run', { tool: 'mcp__bambu__bambu_status' }, ($, e, next) => runToolHook($, e, next) as any)
  on('tool.run', { tool: 'mcp__bambu__bambu_ams' }, ($, e, next) => runToolHook($, e, next) as any)
  on('tool.check', { tool: 'mcp__bambu__bambu_status' }, toolCheck as any)
  on('tool.check', { tool: 'mcp__bambu__bambu_ams' }, toolCheck as any)

  on('ui.render', { component: 'Pane' }, onPaneRender as any)
}
