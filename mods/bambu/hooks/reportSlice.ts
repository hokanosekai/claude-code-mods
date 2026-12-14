// Text of a slice job (see report.ts for the framing rule).
import type { SliceJob } from '../types'
import { clean } from './sanitize'
import { duration, errorReport, t } from './report'

export function sliceReport(j: SliceJob, forModel: boolean): string {
  if (j.state === 'running') return `découpe en cours : ${j.percent} %${j.message ? ` (${t('phase', j.message, forModel)})` : ''}`
  if (j.state === 'failed') return errorReport(j.error ?? { code: 'internal', message: '' }, forModel)
  const r = j.result
  if (!r) return 'découpe terminée, résultat illisible'
  const out = [`découpe terminée, id ${r.sliceId}, sha256 ${r.sha256.slice(0, 12)}`]
  for (const p of r.plates) out.push(`plaque ${p.index} : ${duration(p.timeSec)}, ${p.grams.map(x => `${x.toFixed(1)} g`).join(' + ') || '--'}`)
  out.push(`machine ${t('machine', r.machine, forModel)}, process ${t('process', r.process, forModel)}, filaments ${r.filaments.map(f => t('filament', f, forModel)).join(', ')}`)
  for (const o of r.overrides) out.push(`réglage ${clean(o.key, 60)} = ${clean(o.value, 60)} (${t('reason', o.reason || 'sans raison', forModel)})`)
  for (const w of [...r.warnings, ...r.plates.flatMap(p => p.warnings)]) out.push(`attention : ${t('warning', w, forModel)}`)
  return out.join('\n')
}
