// Lead election: one key, one holder. A holder whose process is gone counts as no holder.
import { isMine, KEY, type Entry, type Lead, type Owner } from './registry'
import { cas, ownerAlive, SKIP } from './store'

const isLead = (v: unknown): v is Lead =>
  v !== null && typeof v === 'object' && typeof (v as Lead).owner === 'object' && (v as Lead).owner !== null && Number.isInteger((v as Lead).owner.pid)

const sameOwner = (a?: Owner, b?: Owner) => !!a && !!b && a.pid === b.pid && a.procStart === b.procStart

export async function leadOf($: any, _now: number): Promise<Lead | undefined> {
  const raw = await $.store.get(KEY.lead)
  if (raw === undefined || raw === null) return undefined
  const held = isLead(raw) ? raw : undefined
  if (held && (await ownerAlive($, held.owner))) return held
  await cas<Lead>($, KEY.lead, (cur) => (cur !== undefined && JSON.stringify(cur) === JSON.stringify(raw) ? undefined : SKIP))
  return undefined
}

async function myLabel($: any, o: Owner): Promise<string> {
  const keys: string[] = (await $.store.keys()).filter((k: string) => k.startsWith(KEY.prefix))
  for (const k of keys) {
    const e = (await $.store.get(k)) as Entry | undefined
    if (e && e.state === 'live' && isMine(e, o)) return e.scope
  }
  return 'hand-started'
}

export async function takeLead(
  $: any,
  o: Owner,
  force: boolean,
  now: number,
): Promise<{ ok: true; previous?: Owner } | { ok: false; holder: Owner }> {
  let holder: Owner = o
  for (let round = 0; round < 2; round++) {
    const raw = await $.store.get(KEY.lead)
    const checked = isLead(raw) ? raw : undefined
    const alive = checked && !isMine(checked, o) ? await ownerAlive($, checked.owner) : false
    let outcome: 'free' | 'mine' | 'dead' | 'forced' | 'held' | 'changed' = 'free'
    let previous: Owner | undefined
    const r = await cas<Lead>($, KEY.lead, (cur) => {
      previous = undefined
      if (!isLead(cur)) return (outcome = 'free'), { owner: { ...o }, since: now }
      if (isMine(cur, o)) return (outcome = 'mine'), { owner: { ...o }, since: cur.since }
      holder = cur.owner
      if (!sameOwner(cur.owner, checked?.owner)) return (outcome = 'changed'), SKIP
      if (!alive) return (outcome = 'dead'), { owner: { ...o }, since: now }
      if (!force) return (outcome = 'held'), SKIP
      previous = cur.owner
      return (outcome = 'forced'), { owner: { ...o }, since: now }
    })
    if (!r.ok) return { ok: false, holder }
    if (outcome === 'changed') continue
    if (outcome === 'held') return { ok: false, holder }
    if (outcome === 'forced' && previous) {
      if (previous.address) {
        const label = await myLabel($, o)
        try {
          await $.session.send({ to: previous.address, text: `[crew] lead role taken by another session (${label}). You are no longer the lead.` })
        } catch (err) {
          await $.ui.log(`crew: could not tell the previous lead (${(err as Error)?.message ?? err})`)
        }
      }
      return { ok: true, previous }
    }
    return { ok: true }
  }
  return { ok: false, holder }
}

export async function dropLeadIfMine($: any, o: Owner, opts: { attempts?: number } = {}): Promise<void> {
  await cas<Lead>($, KEY.lead, (cur) => (isLead(cur) && isMine(cur, o) ? undefined : SKIP), opts)
}
