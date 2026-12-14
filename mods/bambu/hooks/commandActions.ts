// /bambu print, pause, resume, stop, temp and ams-slot: what the person types is parsed here, then goes through
// runAction like a tool call, with the confirmations spec 7 gives to a typed command.
import type { EngineInterface } from 'claude-code'

import { type ActionSpec, runAction } from './actions'
import { resolvePath } from './paths'
import { toStaged } from './repliesActions'
import { errorReport } from './report'
import { rpcCall } from './rpc'

export const ACTION_COMMANDS = ['print', 'pause', 'resume', 'stop', 'temp', 'ams-slot'] as const
export const USAGE_PRINT = 'usage : /bambu print <fichier.3mf> [plaque]'
export const USAGE_TEMP = 'usage : /bambu temp buse|plateau <°C> (0 éteint)'
export const USAGE_SLOT = 'usage : /bambu ams-slot <slot global> "<preset de filament>" [couleur RRGGBB]'

// Words split on spaces; a double-quoted run is one word (preset names and paths hold spaces).
export function words(s: string): string[] {
  const out: string[] = []
  const re = /"([^"]*)"|(\S+)/g
  for (let m = re.exec(s); m; m = re.exec(s)) out.push(m[1] ?? m[2] ?? '')
  return out
}

export type Parsed = { spec: ActionSpec } | { print: { path: string; plate: number } } | { error: string }

const COLOR = /^#?[0-9A-Fa-f]{6}([0-9A-Fa-f]{2})?$/

export function parseAction(sub: string, rest: string): Parsed {
  const w = words(rest)
  switch (sub) {
    case 'pause':
    case 'resume':
    case 'stop':
      return w.length === 0 ? { spec: { kind: sub } } : { error: `usage : /bambu ${sub}` }
    case 'temp': {
      const target = { buse: 'nozzle', nozzle: 'nozzle', plateau: 'bed', bed: 'bed' }[(w[0] ?? '').toLowerCase()] as 'nozzle' | 'bed' | undefined
      const c = Number(w[1])
      if (!target || w.length !== 2 || !/^\d{1,3}$/.test(w[1] ?? '') || !Number.isInteger(c)) return { error: USAGE_TEMP }
      return { spec: { kind: 'temp', target, celsius: c } }
    }
    case 'ams-slot': {
      const slot = Number(w[0])
      if (w.length < 2 || !/^\d{1,3}$/.test(w[0] ?? '') || !((slot >= 0 && slot < 128) || slot === 254)) return { error: USAGE_SLOT }
      const color = w.length >= 3 && COLOR.test(w[w.length - 1] ?? '') ? (w[w.length - 1] as string).replace(/^#/, '') : undefined
      const preset = w.slice(1, color ? -1 : undefined).join(' ')
      return preset === '' || preset.length > 200 ? { error: USAGE_SLOT } : { spec: { kind: 'ams_slot', slot, filamentPreset: preset, color } }
    }
    case 'print': {
      const plate = w[1] === undefined ? 1 : Number(w[1])
      if (w.length < 1 || w.length > 2 || !Number.isInteger(plate) || plate < 1 || plate > 999) return { error: USAGE_PRINT }
      return { print: { path: w[0] as string, plate } }
    }
  }
  return { error: 'commande inconnue' }
}

export async function actionCommand($: EngineInterface, sub: string, rest: string): Promise<string> {
  const p = parseAction(sub, rest)
  if ('error' in p) return p.error
  if ('spec' in p) return (await runAction($, p.spec, 'command')).result
  // A file the person names: copied into a job folder and hashed by the helper, then handled like a slice, except that
  // it is marked external (G-code not checked here) and only this command may send it.
  const path = await resolvePath($, p.print.path)
  if (!path) return USAGE_PRINT
  const o = await rpcCall($, 'print.stage', { path }, 60_000)
  if (!o.ok) return errorReport(o.error, false)
  const staged = toStaged(o.result)
  if (!staged) return 'bambu: réponse du helper illisible'
  return (await runAction($, { kind: 'print', sliceId: staged.sliceId, plate: p.print.plate }, 'command')).result
}
