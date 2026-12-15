import { isExpired, KEY, type Entry, type Owner } from './registry'
import { sessionFile, startMatches } from './identity'

export const SKIP: unique symbol = Symbol('crew.skip')

export type CasResult<T> = { ok: true; value: T | undefined } | { ok: false; reason: 'conflict' | 'lock' }

const BACKOFF_MS = [50, 100, 200, 400]
const PS_TIMEOUT_MS = 2000

// Compare-and-swap on one key. fn sees the current value: SKIP leaves it, undefined deletes it, anything else is written.
// Only a rejection from $.store (a refused lock) answers 'lock'; an exception from fn propagates.
export async function cas<T>(
  $: any,
  key: string,
  fn: (cur: T | undefined) => T | undefined | typeof SKIP,
  opts: { attempts?: number } = {},
): Promise<CasResult<T>> {
  const last = Math.min(opts.attempts ?? BACKOFF_MS.length + 1, BACKOFF_MS.length + 1) - 1
  for (let attempt = 0; attempt <= last; attempt++) {
    if (attempt > 0) await $.clock.sleep(BACKOFF_MS[attempt - 1])
    let got: any
    try {
      got = await $.store.get(key, { isVersioned: true })
    } catch {
      return { ok: false, reason: 'lock' }
    }
    const cur = (got.version === 0 ? undefined : got.value) as T | undefined
    const next = fn(cur)
    if (next === SKIP) return { ok: true, value: cur }
    if (next === undefined && got.version === 0) return { ok: true, value: undefined }
    try {
      if (next === undefined) {
        const r = await $.store.delete(key, { ifVersion: got.version })
        if (r.isDeleted) return { ok: true, value: undefined }
      } else {
        const r = await $.store.set(key, next, { ifVersion: got.version })
        if (r.isSet) return { ok: true, value: next as T }
      }
    } catch {
      return { ok: false, reason: 'lock' }
    }
  }
  return { ok: false, reason: 'conflict' }
}

const isObject = (v: unknown): v is Entry => v !== null && typeof v === 'object' && !Array.isArray(v)

const validOwner = (e: Entry): boolean =>
  isObject(e.owner) && Number.isInteger(e.owner.pid) && e.owner.pid > 0 && typeof e.owner.procStart === 'string'

// One ps for every pid: the set of pids that exist, or null when ps itself is unusable. ps exits 1 when some
// pid is absent, so 0 and 1 both carry an answer; anything else (not installed, error) is "unavailable".
export async function existingPids($: any, pids: number[]): Promise<Set<number> | null> {
  if (pids.length === 0) return new Set()
  try {
    const r = await $.process.run(['ps', '-o', 'pid=', '-p', pids.join(',')], { timeoutMs: PS_TIMEOUT_MS })
    if (r.exitCode !== 0 && r.exitCode !== 1) return null
    return new Set(String(r.stdout ?? '').split('\n').map((l) => Number(l.trim())).filter((n) => Number.isInteger(n) && n > 0))
  } catch {
    return null
  }
}

// All entries, sorted by scope. Expired pending entries, invalid live ones and live ones whose owner process is
// gone are purged on the way (only while the stored entry is unchanged).
export async function listEntries($: any, now: number): Promise<Entry[]> {
  const keys: string[] = (await $.store.keys()).filter((k: string) => k.startsWith(KEY.prefix))
  const items: { key: string; e: Entry }[] = []
  for (const key of keys) {
    const e = await $.store.get(key)
    if (isObject(e)) items.push({ key, e })
  }
  const pids = [...new Set(items.filter((i) => i.e.state === 'live' && validOwner(i.e)).map((i) => i.e.owner!.pid))]
  const present = await existingPids($, pids)
  if (present === null && pids.length > 0) await $.ui.log('crew: ps unavailable, liveness from session files only')

  const purge = (key: string, e: Entry) =>
    cas<Entry>($, key, (cur) => (cur && JSON.stringify(cur) === JSON.stringify(e) ? undefined : SKIP))

  const kept: Entry[] = []
  for (const { key, e } of items) {
    if (isExpired(e, now)) {
      await purge(key, e)
      continue
    }
    if (e.state === 'live') {
      if (!validOwner(e)) {
        await purge(key, e)
        continue
      }
      const o = e.owner!
      let alive: boolean
      if (present !== null) alive = present.has(o.pid) && (o.procStart === '' || (await startMatches($, o.pid, o.procStart)))
      else if (o.procStart.startsWith('ps:')) alive = true // ps is down and the tag needs it: cannot tell, keep
      else alive = (await sessionFile($, o.pid)) !== null && (o.procStart === '' || (await startMatches($, o.pid, o.procStart)))
      if (!alive) {
        await purge(key, e)
        continue
      }
    }
    kept.push(e)
  }
  await purgeStalePairs($, now)
  return kept.sort((a, b) => (a.scope < b.scope ? -1 : a.scope > b.scope ? 1 : 0))
}

// A pair whose messages are all older than an hour counts for nothing: its key goes with the sweep.
async function purgeStalePairs($: any, now: number): Promise<void> {
  try {
    const keys: string[] = (await $.store.keys()).filter((k: string) => k.startsWith(KEY.pairPrefix))
    for (const key of keys) {
      const rec = await $.store.get(key)
      const stamps: unknown[] = Array.isArray(rec?.stamps) ? rec.stamps : []
      if (stamps.some((t) => typeof t === 'number' && now - t < 3_600_000)) continue
      await cas<unknown>($, key, (cur) => (JSON.stringify(cur) === JSON.stringify(rec) ? undefined : SKIP), { attempts: 1 })
    }
  } catch {
    // housekeeping only
  }
}

// Same verdict as listEntries gives one live owner: one ps for its pid, session file when ps is unusable.
export async function ownerAlive($: any, o: Owner): Promise<boolean> {
  if (!Number.isInteger(o.pid) || o.pid <= 0 || typeof o.procStart !== 'string') return false
  const present = await existingPids($, [o.pid])
  if (present !== null) return present.has(o.pid) && (o.procStart === '' || (await startMatches($, o.pid, o.procStart)))
  if (o.procStart.startsWith('ps:')) return true
  return (await sessionFile($, o.pid)) !== null && (o.procStart === '' || (await startMatches($, o.pid, o.procStart)))
}
