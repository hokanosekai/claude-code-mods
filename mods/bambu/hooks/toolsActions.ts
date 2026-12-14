// The tools that move the printer: bambu_print, bambu_pause, bambu_resume, bambu_stop, bambu_set_temp, bambu_set_ams_slot.
// Each one validates its input, then goes through runAction, which asks the person: Claude never acts on its own.
import type { EngineInterface } from 'claude-code'

import { runAction } from './actions'
import { SLICE_ID } from './repliesActions'
import { refuse } from './report'

export const ACTION_TOOLS = ['bambu_print', 'bambu_pause', 'bambu_resume', 'bambu_stop', 'bambu_set_temp', 'bambu_set_ams_slot'] as const
export type ActionTool = (typeof ACTION_TOOLS)[number]

export async function runActionTool($: EngineInterface, name: ActionTool, args: Record<string, unknown>): Promise<{ result: string }> {
  switch (name) {
    case 'bambu_print': {
      // Only a slice the helper made itself: a path or a file the helper did not slice is never accepted here.
      if (typeof args.sliceId !== 'string' || !SLICE_ID.test(args.sliceId) || !args.sliceId.startsWith('s_')) return refuse('sliceId invalide : utilise celui de bambu_slice_status')
      const plate = args.plate === undefined ? 1 : args.plate
      if (typeof plate !== 'number' || !Number.isInteger(plate) || plate < 1 || plate > 999) return refuse('plate : un entier de 1 à 999')
      let slots: number[] | undefined
      if (args.amsSlots !== undefined) {
        const a = args.amsSlots
        if (!Array.isArray(a) || a.length < 1 || a.length > 16) return refuse('amsSlots : 1 à 16 entrées, une par filament de la plaque')
        slots = []
        for (const e of a) {
          const g = e === 'external' ? 254 : e
          if (typeof g !== 'number' || !Number.isInteger(g) || !((g >= 0 && g < 128) || g === 254)) return refuse('amsSlots : chaque entrée est un id de slot (AMS*4+slot, 0 à 127) ou "external"')
          slots.push(g)
        }
      }
      return runAction($, { kind: 'print', sliceId: args.sliceId, plate, ...(slots ? { slots } : {}) }, 'tool')
    }
    case 'bambu_pause': return runAction($, { kind: 'pause' }, 'tool')
    case 'bambu_resume': return runAction($, { kind: 'resume' }, 'tool')
    case 'bambu_stop': return runAction($, { kind: 'stop' }, 'tool')
    case 'bambu_set_temp': {
      if (args.target !== 'nozzle' && args.target !== 'bed') return refuse('target : nozzle ou bed')
      const c = args.celsius
      if (typeof c !== 'number' || !Number.isInteger(c) || c < 0 || c > 300) return refuse('celsius : un entier de 0 à 300 (0 éteint)')
      return runAction($, { kind: 'temp', target: args.target, celsius: c }, 'tool')
    }
    case 'bambu_set_ams_slot': {
      const s = args.slot
      if (typeof s !== 'number' || !Number.isInteger(s) || !((s >= 0 && s < 128) || s === 254)) return refuse('slot : index global (AMS*4+slot, 254 pour la bobine externe)')
      if (typeof args.filamentPreset !== 'string' || args.filamentPreset === '' || args.filamentPreset.length > 200) return refuse('filamentPreset : un nom de preset de filament')
      if (args.color !== undefined && (typeof args.color !== 'string' || !/^#?[0-9A-Fa-f]{6}([0-9A-Fa-f]{2})?$/.test(args.color))) return refuse('color : RRGGBB ou RRGGBBAA')
      return runAction($, { kind: 'ams_slot', slot: s, filamentPreset: args.filamentPreset, color: typeof args.color === 'string' ? args.color.replace(/^#/, '') : undefined }, 'tool')
    }
  }
}
