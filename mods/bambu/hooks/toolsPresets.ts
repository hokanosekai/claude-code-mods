// bambu_presets and bambu_preset_detail: ask the helper, frame what comes back.
import type { EngineInterface } from 'claude-code'

import { fail, presetDetailReport, presetListReport, refuse } from './report'
import { isKind, toPresetDetail, toPresetList } from './replies'
import { rpcCall } from './rpc'

export async function runPresetTool($: EngineInterface, name: 'bambu_presets' | 'bambu_preset_detail', args: Record<string, unknown>): Promise<{ result: string }> {
  if (name === 'bambu_presets') {
    if (args.kind !== undefined && !isKind(args.kind)) return refuse('kind doit valoir machine, filament ou process')
    const o = await rpcCall($, 'presets.list', {
      kind: args.kind, text: typeof args.query === 'string' ? args.query.slice(0, 80) : '',
      machine: typeof args.machine === 'string' ? args.machine.slice(0, 200) : '', all: args.all === true,
    })
    if (!o.ok) return fail(o.error)
    const r = toPresetList(o.result)
    return r ? { result: presetListReport(r, true) } : refuse('réponse du helper illisible')
  }
  if (!isKind(args.kind) || typeof args.name !== 'string' || args.name === '') return refuse('kind et name sont requis')
  const o = await rpcCall($, 'presets.detail', { kind: args.kind, name: args.name.slice(0, 200) })
  if (!o.ok) return fail(o.error)
  const r = toPresetDetail(o.result)
  return r ? { result: presetDetailReport(r, true) } : refuse('réponse du helper illisible')
}
