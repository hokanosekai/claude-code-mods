// Primitives for rebuilding typed values from untrusted JSON: a wrong type becomes null, never an exception.

export const isObj = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v)

export const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

export const pct = (v: unknown): number | null => {
  const n = num(v)
  return n === null ? null : Math.min(100, Math.max(0, n))
}

// Stored strings are bounded by code point, so a cut never splits a surrogate pair.
export const MAX_STR = 200
export const cut = (v: string, max: number): string => {
  const chars = Array.from(v)
  return chars.length > max ? chars.slice(0, max).join('') : v
}
export const str = (v: unknown, max = MAX_STR): string | null => (typeof v === 'string' ? cut(v, max) : null)

export const index = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null)

export const oneOf = <T extends string>(list: readonly T[], v: unknown): T | null =>
  (list as readonly unknown[]).includes(v) ? (v as T) : null

// At most `max` items of an array, each rebuilt by `f`; an item that does not rebuild is dropped.
export const list = <T>(v: unknown, max: number, f: (x: unknown) => T | null): T[] =>
  Array.isArray(v) ? v.slice(0, max).flatMap(x => { const r = f(x); return r === null ? [] : [r] }) : []
