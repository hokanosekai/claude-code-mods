// Texts of the 3MF and mesh inspection (see report.ts for the framing rule).
import type { Match } from './match'
import type { Inspect3mf, MeshInfo } from './replies3mf'
import { duration, grams, t } from './report'

export function inspectReport(i: Inspect3mf, m: Match | null, forModel: boolean): string {
  const out = [
    `3MF ${t('title', i.title || '(sans titre)', forModel)} (${t('app', i.application || '?', forModel)}), ${i.sliced ? 'déjà découpé' : 'non découpé'}`,
    `machine du projet : ${t('model', i.model || '?', forModel)} buse ${t('nozzle', i.nozzle || '?', forModel)}`,
  ]
  for (const p of i.plates)
    out.push(`plaque ${p.index} : ${t('name', p.name || '-', forModel)}, ${p.sliced ? `${duration(p.predictionSec)}, ${grams(p.weightG)}` : 'non découpée'}, ${p.objects.length} objet(s)${p.objects.length > 0 ? ` : ${p.objects.slice(0, 10).map(o => t('object', o, forModel)).join(', ')}${p.objects.length > 10 ? ', …' : ''}` : ''}`)
  for (const f of i.filaments) {
    const pick = m?.picks.find(x => x.id === f.id)
    const slot = pick ? (pick.slot === null ? 'aucun slot' : `slot ${pick.slot} (${pick.quality})`) : ''
    out.push(`filament ${f.id} : ${t('type', f.type || '?', forModel)} ${f.color || 'couleur ?'}${f.usedG !== null ? ` ${grams(f.usedG)}` : ''}${slot ? ` -> ${slot}` : ''}`)
  }
  for (const w of [...i.warnings, ...(m?.warnings ?? [])]) out.push(`attention : ${t('warning', w, forModel)}`)
  return out.join('\n')
}

export function meshReport(s: MeshInfo, forModel: boolean): string {
  const [x, y, z] = s.size.map(v => v.toFixed(1))
  return [
    `${s.format.toUpperCase()} : ${s.triangles} triangles, ${x} x ${y} x ${z} mm, volume ${(s.volumeMm3 / 1000).toFixed(1)} cm3`,
    ...s.warnings.map(w => `attention : ${t('warning', w, forModel)}`),
  ].join('\n')
}
