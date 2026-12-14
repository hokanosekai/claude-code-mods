// Answers of the 3MF and mesh RPC methods, rebuilt strictly (same rules as replies.ts).
import { text } from './replies'
import { index, isObj, list, num, oneOf } from './shape'

export type Inspect3mf = {
  title: string
  designer: string
  application: string
  sliced: boolean
  plates: { index: number; name: string; objects: string[]; sliced: boolean; predictionSec: number | null; weightG: number | null }[]
  filaments: { id: number; type: string; color: string; usedG: number | null }[]
  model: string
  nozzle: string
  warnings: string[]
}

export function toInspect(raw: unknown): Inspect3mf | null {
  if (!isObj(raw) || !Array.isArray(raw.plates) || !Array.isArray(raw.filaments)) return null
  return {
    title: text(raw.title, 120), designer: text(raw.designer, 120), application: text(raw.application, 80),
    sliced: raw.sliced === true,
    plates: list(raw.plates, 64, x => {
      if (!isObj(x)) return null
      const i = index(x.index)
      return i === null ? null : {
        index: i, name: text(x.name, 80), sliced: x.sliced === true,
        objects: list(x.objects, 50, o => (typeof o === 'string' ? text(o, 80) : null)),
        predictionSec: num(x.predictionSec), weightG: num(x.weightG),
      }
    }),
    filaments: list(raw.filaments, 32, x => {
      if (!isObj(x)) return null
      const id = index(x.id)
      const color = typeof x.color === 'string' && /^#[0-9A-Fa-f]{6}$/.test(x.color) ? x.color.toUpperCase() : ''
      return id === null || id < 1 ? null : { id, type: text(x.type, 20), color, usedG: num(x.usedG) }
    }),
    model: text(raw.model, 60), nozzle: text(raw.nozzle, 10),
    warnings: list(raw.warnings, 20, x => (typeof x === 'string' ? text(x, 200) : null)),
  }
}

export type MeshInfo = { format: 'stl' | 'obj'; triangles: number; size: [number, number, number]; volumeMm3: number; warnings: string[] }

export function toMesh(raw: unknown): MeshInfo | null {
  if (!isObj(raw)) return null
  const format = oneOf(['stl', 'obj'] as const, raw.format)
  const size = Array.isArray(raw.size) && raw.size.length === 3 ? raw.size.map(num) : null
  const triangles = index(raw.triangles)
  const volume = num(raw.volumeMm3)
  if (!format || !size || size.some(s => s === null) || triangles === null || volume === null) return null
  return { format, triangles, size: size as [number, number, number], volumeMm3: volume, warnings: list(raw.warnings, 20, x => (typeof x === 'string' ? text(x, 200) : null)) }
}
