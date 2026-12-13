// bambu_inspect_3mf and bambu_analyze.
import type { EngineInterface } from 'claude-code'

import { matchFilaments } from './match'
import { resolvePath } from './paths'
import { fail, refuse } from './report'
import { inspectReport, meshReport } from './report3mf'
import { toInspect, toMesh } from './replies3mf'
import { rpcCall } from './rpc'
import { printer } from './state'

export async function run3mfTool($: EngineInterface, name: 'bambu_inspect_3mf' | 'bambu_analyze', args: Record<string, unknown>): Promise<{ result: string }> {
  const p = await resolvePath($, args.path)
  if (!p) return refuse('chemin invalide')
  if (name === 'bambu_analyze') {
    const o = await rpcCall($, 'analyze', { path: p })
    if (!o.ok) return fail(o.error)
    const r = toMesh(o.result)
    return r ? { result: meshReport(r, true) } : refuse('réponse du helper illisible')
  }
  const o = await rpcCall($, 'inspect', { path: p })
  if (!o.ok) return fail(o.error)
  const r = toInspect(o.result)
  if (!r) return refuse('réponse du helper illisible')
  const pr = await printer($)
  const m = pr && r.filaments.length > 0 ? matchFilaments(r.filaments, pr) : null
  return { result: inspectReport(r, m, true) }
}
