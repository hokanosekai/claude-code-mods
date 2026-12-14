// bambu_slice and bambu_slice_status.
import type { EngineInterface } from 'claude-code'

import { resolvePath } from './paths'
import { fail, refuse } from './report'
import { sliceReport } from './reportSlice'
import { toSliceJob, toStarted } from './repliesSlice'
import { rpcCall } from './rpc'
import { isObj } from './shape'
import { lostJob, putSlice, slices } from './state'

export async function runSliceTool($: EngineInterface, name: 'bambu_slice' | 'bambu_slice_status', args: Record<string, unknown>): Promise<{ result: string }> {
  if (name === 'bambu_slice_status') {
    if (typeof args.jobId !== 'string' || !/^[0-9a-f]{16}$/.test(args.jobId)) return refuse('jobId invalide')
    const o = await rpcCall($, 'slice.status', { jobId: args.jobId })
    if (!o.ok) {
      // The helper forgot the job (restart) or is gone: it will never finish, so the stored job must not stay running.
      if (o.error.code === 'unknown_job' || o.error.code === 'helper_gone') {
        const known = (await slices($))[args.jobId]
        if (known && known.state === 'running') await putSlice($, lostJob(known))
      }
      return fail(o.error)
    }
    const j = toSliceJob(o.result)
    if (!j) return refuse('réponse du helper illisible')
    await putSlice($, j)
    return { result: sliceReport(j, true) }
  }
  const p = await resolvePath($, args.path)
  if (!p) return refuse('chemin invalide')
  const fils = Array.isArray(args.filaments) ? args.filaments : null
  if (!fils || fils.length < 1 || fils.length > 16 || fils.some(f => typeof f !== 'string')) return refuse('filaments : 1 à 16 noms de preset')
  if (typeof args.machine !== 'string' || typeof args.process !== 'string') return refuse('machine et process sont requis')
  if (args.machine.length > 200 || args.process.length > 200 || fils.some(f => (f as string).length > 200)) return refuse('nom de preset trop long (200 caractères au plus)')
  const overrides: Record<string, { value: unknown; reason: string }> = {}
  if (args.overrides !== undefined) {
    if (!isObj(args.overrides)) return refuse('overrides : un objet nom -> {value, reason}')
    if (Object.keys(args.overrides).length > 20) return refuse('overrides : 20 au plus')
    for (const [k, v] of Object.entries(args.overrides)) {
      if (k.length > 60) return refuse('override : nom de réglage trop long (60 caractères au plus)')
      if (!isObj(v) || !['string', 'number', 'boolean'].includes(typeof v.value)) return refuse(`override ${k} : value attendue`)
      overrides[k] = { value: v.value, reason: typeof v.reason === 'string' ? v.reason.slice(0, 200) : '' }
    }
  }
  const o = await rpcCall($, 'slice.start', {
    path: p, machine: args.machine, process: args.process, filaments: fils as string[],
    plate: typeof args.plate === 'number' && Number.isInteger(args.plate) ? args.plate : 0, overrides,
  })
  if (!o.ok) return fail(o.error)
  const s = toStarted(o.result)
  if (!s) return refuse('réponse du helper illisible')
  await putSlice($, { jobId: s.jobId, state: 'running', percent: 0, message: 'préparation', error: null, result: null })
  return { result: `bambu: découpe lancée, jobId ${s.jobId}. Suis-la avec bambu_slice_status.` }
}
