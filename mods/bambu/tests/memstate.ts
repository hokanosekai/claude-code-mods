// An in-memory `$.state` port: the test's own `$` has none, so a test lends this one to modules that use atoms.
export const memoryState = () => {
  const m = new Map<string, { value: unknown; version: number }>()
  const k = (ref: any) => `${ref.plugin}/${ref.key}`
  return {
    get: async (ref: any) => m.get(k(ref)) ?? { value: undefined, version: 0 },
    set: async (ref: any, value: unknown, o?: { ifVersion?: number }) => {
      const cur = m.get(k(ref))?.version ?? 0
      if (o?.ifVersion !== undefined && o.ifVersion !== cur) return { isSet: false, version: cur }
      m.set(k(ref), { value, version: cur + 1 })
      return { isSet: true, version: cur + 1 }
    },
  }
}
