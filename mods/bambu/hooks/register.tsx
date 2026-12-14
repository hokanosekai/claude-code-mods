// bambu: live status of a Bambu Lab printer on the LAN.
import type { EngineInterface, PluginOptions, Register } from 'claude-code'

import { ensureHelper, verifier } from './bootstrap'
import { answer, helperCommand } from './command'
import { ACTION_COMMANDS, actionCommand } from './commandActions'
import { type Launch, supervise } from './helper'
import { rpcAttach, rpcDetach, rpcLiveToken, rpcOnResult } from './rpc'
import { PRINTER_ID, asModel } from './model'
import { PANE_ID, onPaneRender } from './panel'
import { HELPER } from './pinned'
import type { HelperEvent } from './proto'
import { clean, mask } from './sanitize'
import { toSliceJob } from './repliesSlice'
import { toPrintTask } from './repliesActions'
import { prints, armTicker, failRunningPrints, failRunningSlices, markStale, newGeneration, printer, putPrint, putPrinter, putSlice, readHelper, refreshStatus, setHelper } from './state'
import { flush, noteSent, notePrintFailed, turnEvent, watchStep, watchTick } from './watch'
import { env as watchEnv } from './watch'
import { loadHms, setStudioDir } from './hms'
import { labelOf } from './report'
import { NAMES, PREFIX, registerTools, runHelperTool, runTool, toolCheck } from './tools'
import type { ToolName } from './tools'

type Config = {
  host: string; serial: string; accessCode: string; model: string; helperPath: string
  nozzle: string; studioDir: string; slicerPath: string
  notify?: boolean
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
const configOf = (o: PluginOptions): Config => ({
  host: str(o.host), serial: str(o.serial), accessCode: str(o.access_code), model: str(o.model), helperPath: str(o.helper_path),
  nozzle: str(o.nozzle), studioDir: str(o.bambu_studio_dir), slicerPath: str(o.slicer_path),
  notify: o.notify_claude !== false,
})

// Resolves the binary to run: helper_path (not hashed), or the pinned release downloaded and hash-checked.
async function resolveHelper($: EngineInterface, cfg: Config): Promise<{ path: string; verify: () => Promise<boolean> } | { error: string }> {
  const r = await ensureHelper($, cfg.helperPath, HELPER)
  return r.ok ? { path: r.path, verify: verifier($, r) } : { error: r.reason }
}

export async function onEvent($: EngineInterface, ev: HelperEvent, secrets: readonly string[]): Promise<void> {
  if (ev.t === 'state' && ev.state.id === PRINTER_ID) {
    const before = await printer($)
    if (ev.state.errors.length > 0) await loadHms($, ev.state.model) // before the panel draws the meaning
    await putPrinter($, ev.state)
    await watchStep($, before, ev.state).catch(() => {})
  }
  else if (ev.t === 'log' && ev.level !== 'info') $.ui.log(`bambu-helper: ${clean(mask(ev.msg, secrets), 300)}`, { to: 'debug' })
  else if (ev.t === 'res') rpcOnResult(ev)
  else if (ev.t === 'print') {
    const t = toPrintTask(ev.print)
    if (t) {
      const was = (await prints($))[t.printId]?.phase
      await putPrint($, t)
      if (t.phase === 'sent') await noteSent($).catch(() => {})
      // A failure after the send started: the panel card is easy to miss, so say it once, and wake Claude with fixed text.
      if (t.phase === 'failed' && was !== 'failed') {
        const code = t.error?.code ?? 'inconnu'
        const detail = t.error?.message ? ` : ${clean(mask(t.error.message, secrets), 200)}` : ''
        try { $.ui.toast(`Échec de l’impression : ${labelOf(code) ?? `erreur ${clean(code, 40)}`}${detail}`) } catch {}
        await notePrintFailed($, code).catch(() => {})
      }
    }
  }
  else if (ev.t === 'job') {
    const j = toSliceJob(ev.job)
    if (j) await putSlice($, j)
  }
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
  try { await failRunningSlices($) } catch {} // the slicer of an earlier helper died with it
  try { await failRunningPrints($) } catch {}
  await stopHelper($) // a child an older boot left running is not ours: never two helpers on one printer
  // No printer is not a reason to stay down: presets, 3MF inspection and slicing need none. Without host,
  // serial and access code the helper runs with its MQTT bridge off and the phase says so (no_printer).
  const hasPrinter = Boolean(cfg.host && cfg.serial && cfg.accessCode)
  await setHelper($, { phase: 'installing', detail: null })
  const bin = await resolveHelper($, cfg)
  if ('error' in bin) {
    await setHelper($, { phase: 'failed', detail: bin.error })
    return
  }
  const launch: Launch = {
    argv: [bin.path, 'run'],
    env: {
      BAMBU_HOST: hasPrinter ? cfg.host : '',
      BAMBU_SERIAL: hasPrinter ? cfg.serial : '',
      BAMBU_ACCESS_CODE: hasPrinter ? cfg.accessCode : '',
      BAMBU_MODEL: asModel(cfg.model),
      BAMBU_ID: PRINTER_ID,
      BAMBU_NOZZLE: cfg.nozzle,
      BAMBU_STUDIO_DIR: cfg.studioDir,
      BAMBU_SLICER_PATH: cfg.slicerPath,
      BAMBU_DATA_DIR: str((await $.process.hookEnv())?.CLAUDE_PLUGIN_DATA),
    },
  }
  const secrets = hasPrinter ? [cfg.serial, cfg.accessCode] : []
  await supervise($, launch, secrets, {
    isCurrent,
    verify: bin.verify,
    onPhase: async (phase, detail) => {
      if (!(await isCurrent())) return
      await setHelper($, phase === 'running' ? { phase: hasPrinter ? phase : 'no_printer', version: detail, detail: null } : { phase, detail })
    },
    onEvent: ev => onEvent($, ev, secrets),
  }, { onOpen: rpcAttach, onClose: rpcDetach })
}

export async function runToolHook($: EngineInterface, e: { tool: string }, next: (e: any) => unknown): Promise<unknown> {
  if (!NAMES.has(e.tool)) return next(e)
  try {
    const name = e.tool.slice(PREFIX.length) as ToolName
    if (name !== 'bambu_status' && name !== 'bambu_ams') return await runHelperTool($, name, e as unknown as Record<string, unknown>)
    const [p, h, now] = await Promise.all([printer($), readHelper($), $.clock.now()])
    if (name === 'bambu_status' && p && p.errors.length > 0) await loadHms($, p.model)
    return runTool(name, p, h, now)
  } catch {
    return { result: 'bambu: erreur interne' }
  }
}

export async function onCommand($: EngineInterface, e: { args?: string; origin?: { kind?: string } }, cfg?: Config): Promise<{ text: string }> {
  try {
    const raw = (e.args ?? '').trim()
    const m = /^(\S*)\s*([\s\S]*)$/.exec(raw) as RegExpExecArray
    const sub = (m[1] as string).toLowerCase() || 'panel'
    const rest = (m[2] as string).trim() // keeps the case: a path is case-sensitive
    if (sub === 'presets' || sub === 'inspect') return { text: await helperCommand($, sub, rest) }
    if ((ACTION_COMMANDS as readonly string[]).includes(sub)) {
      // A write is the person's own act: a command run by another plugin or a peer (origin other than the person's Enter)
      // is refused, so nothing but the person can print a file the helper did not slice.
      if (e.origin?.kind !== 'composer') return { text: 'bambu : cette commande ne s’exécute que tapée par l’utilisateur, rien n’a été envoyé' }
      return { text: await actionCommand($, sub, rest) }
    }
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
  setStudioDir(cfg.studioDir)
  // Set at every load, so a reload keeps the option; whether a person is at the prompt is learned at session.start.
  watchEnv.notify = cfg.notify !== false

  on('session.start', async ($, e, next) => {
    const result = await next(e)
    watchEnv.notify = cfg.notify !== false
    watchEnv.interactive = (e as { isInteractive?: boolean }).isInteractive !== false
    try { await registerTools($) } catch {}
    try {
      await $.command.register({ name: 'bambu', description: 'Imprimante Bambu : statut, AMS, presets, 3MF, panneau', argumentHint: '[status|ams|panel|presets|inspect|print|pause|resume|stop|temp|ams-slot|restart]' })
    } catch {}
    try { await markStale($) } catch {}
    try { await refreshStatus($) } catch {}
    try { armTicker($, () => watchTick($)) } catch {}
    void boot($, cfg).catch(async () => setHelper($, { phase: 'failed', detail: 'erreur interne au démarrage' }).catch(() => {}))
    return result
  })

  on('command.run', { command: 'bambu' }, ($, e) => onCommand($, e, cfg))

  on('tool.run', { tool: 'mcp__bambu__bambu_status' }, ($, e, next) => runToolHook($, e, next) as any)
  on('tool.run', { tool: 'mcp__bambu__bambu_ams' }, ($, e, next) => runToolHook($, e, next) as any)
  on('tool.run', { tool: 'mcp__bambu__bambu_presets' }, ($, e, next) => runToolHook($, e, next) as any)
  on('tool.run', { tool: 'mcp__bambu__bambu_preset_detail' }, ($, e, next) => runToolHook($, e, next) as any)
  on('tool.run', { tool: 'mcp__bambu__bambu_inspect_3mf' }, ($, e, next) => runToolHook($, e, next) as any)
  on('tool.run', { tool: 'mcp__bambu__bambu_analyze' }, ($, e, next) => runToolHook($, e, next) as any)
  on('tool.run', { tool: 'mcp__bambu__bambu_slice' }, ($, e, next) => runToolHook($, e, next) as any)
  on('tool.run', { tool: 'mcp__bambu__bambu_slice_status' }, ($, e, next) => runToolHook($, e, next) as any)
  on('tool.run', { tool: 'mcp__bambu__bambu_print' }, ($, e, next) => runToolHook($, e, next) as any)
  on('tool.run', { tool: 'mcp__bambu__bambu_pause' }, ($, e, next) => runToolHook($, e, next) as any)
  on('tool.run', { tool: 'mcp__bambu__bambu_resume' }, ($, e, next) => runToolHook($, e, next) as any)
  on('tool.run', { tool: 'mcp__bambu__bambu_stop' }, ($, e, next) => runToolHook($, e, next) as any)
  on('tool.run', { tool: 'mcp__bambu__bambu_set_temp' }, ($, e, next) => runToolHook($, e, next) as any)
  on('tool.run', { tool: 'mcp__bambu__bambu_error_info' }, ($, e, next) => runToolHook($, e, next) as any)
  on('tool.run', { tool: 'mcp__bambu__bambu_set_ams_slot' }, ($, e, next) => runToolHook($, e, next) as any)
  on('tool.check', { tool: 'mcp__bambu__bambu_status' }, toolCheck as any)
  on('tool.check', { tool: 'mcp__bambu__bambu_ams' }, toolCheck as any)
  on('tool.check', { tool: 'mcp__bambu__bambu_presets' }, toolCheck as any)
  on('tool.check', { tool: 'mcp__bambu__bambu_preset_detail' }, toolCheck as any)
  on('tool.check', { tool: 'mcp__bambu__bambu_error_info' }, toolCheck as any)

  on('tool.check', { tool: 'mcp__bambu__bambu_inspect_3mf' }, toolCheck as any)
  on('tool.check', { tool: 'mcp__bambu__bambu_analyze' }, toolCheck as any)
  on('tool.check', { tool: 'mcp__bambu__bambu_slice' }, toolCheck as any)
  on('tool.check', { tool: 'mcp__bambu__bambu_slice_status' }, toolCheck as any)
  // The six action tools are allowed here because they ask the person themselves, in their handler (actions.ts).
  on('tool.check', { tool: 'mcp__bambu__bambu_print' }, toolCheck as any)
  on('tool.check', { tool: 'mcp__bambu__bambu_pause' }, toolCheck as any)
  on('tool.check', { tool: 'mcp__bambu__bambu_resume' }, toolCheck as any)
  on('tool.check', { tool: 'mcp__bambu__bambu_stop' }, toolCheck as any)
  on('tool.check', { tool: 'mcp__bambu__bambu_set_temp' }, toolCheck as any)
  on('tool.check', { tool: 'mcp__bambu__bambu_set_ams_slot' }, toolCheck as any)

  // A model turn is running: no wake-up is submitted until it completes.
  on('turn.start', ($, e, next) => {
    if (e.agentId === undefined) turnEvent(true)
    return next(e)
  })
  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId === undefined) {
      turnEvent(false)
      void flush($).catch(() => {})
    }
    return r
  })

  on('ui.render', { component: 'Pane' }, onPaneRender as any)
}
