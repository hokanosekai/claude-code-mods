// The crew directory as rows and lines, shared by the prompt section (compose.ts), the launch brief and crew_list.
import { mayReach, type Sender } from './access'
import type { Config } from './config'
import { isExpired, KEY, type Entry, type Lead } from './registry'

export type Row = { name: string; state: 'live' | 'stopped' | 'starting'; ephemeral: boolean; group: string; brief: string }

export const firstLine = (s: string, max = 80): string => {
  const l = (s.split('\n').find((x) => x.trim() !== '') ?? '').trim()
  return l.length > max ? l.slice(0, max - 3) + '...' : l
}

// Configured scopes and live ephemerals, sorted by name. The brief is the configured one, never an ephemeral's.
export function directoryRows(entries: Entry[], cfg: Config, now: number): Row[] {
  const live = entries.filter((e) => !isExpired(e, now))
  const byScope = new Map(live.map((e) => [e.scope, e]))
  const names = [...new Set([...Object.keys(cfg.scopes), ...live.filter((e) => e.kind === 'ephemeral').map((e) => e.scope)])].sort()
  return names.map((n) => {
    const e = byScope.get(n)
    const conf = Object.hasOwn(cfg.scopes, n) ? cfg.scopes[n] : undefined
    return {
      name: n,
      state: e ? (e.state === 'live' ? 'live' : 'starting') : 'stopped',
      ephemeral: !conf,
      group: conf ? conf.group : (e?.group ?? 'x'),
      brief: conf ? firstLine(conf.brief) : '',
    }
  })
}

export const rowLine = (r: Row): string => {
  const text = r.ephemeral ? 'ephemeral' : r.brief
  return `- ${r.name} (${r.state})${text ? ` - ${text}` : ''}`
}

export const leadState = (lead: Lead | undefined): 'live' | 'none' => (lead?.owner?.address ? 'live' : 'none')
export const leadLine = (lead: Lead | undefined): string => `- lead (${leadState(lead)}) - coordinates the crew and talks to the person`

// Lead line first, then every row.
// With a sender, never its own scope, and only the scopes its accept_from lets it reach are listed (the lead line always is).
export const reachable = (rows: Row[], sender: Pick<Sender, 'scope' | 'isLead'> | undefined, cfg: Config): Row[] =>
  sender ? rows.filter((r) => r.name !== sender.scope && mayReach(sender, r.name, cfg) === true) : rows

export const directoryLines = (entries: Entry[], lead: Lead | undefined, cfg: Config, now: number, sender?: Pick<Sender, 'scope' | 'isLead'>): string[] => [
  leadLine(lead),
  ...reachable(directoryRows(entries, cfg, now), sender, cfg).map(rowLine),
]

export const LAUNCH_BUDGET = 1500

// The block appended to the first prompt of a launched session. The peer list is cut with "+N more" to fit the budget.
export function launchBlock(scope: string, lines: string[]): string {
  const head = `Crew: you are scope ${scope}.\nPeers (SendMessage by name):`
  const tail = 'Protocol: load /crew:crew-protocol. Call crew_list for the current state.'
  const fixed = head.length + tail.length + 2
  const kept: string[] = []
  let used = fixed
  for (let i = 0; i < lines.length; i++) {
    const more = `+${lines.length - i} more`
    const reserve = i === lines.length - 1 ? 0 : more.length + 1
    if (used + lines[i].length + 1 + reserve > LAUNCH_BUDGET && kept.length > 0) {
      kept.push(`+${lines.length - i} more`)
      break
    }
    kept.push(lines[i])
    used += lines[i].length + 1
  }
  return [head, ...kept, tail].join('\n')
}

export async function readRegistry($: any): Promise<{ entries: Entry[]; lead: Lead | undefined }> {
  const leadRaw = await $.store.get(KEY.lead)
  const lead = leadRaw && typeof leadRaw === 'object' && leadRaw.owner ? (leadRaw as Lead) : undefined
  const keys: string[] = (await $.store.keys()).filter((k: string) => k.startsWith(KEY.prefix))
  const entries: Entry[] = []
  for (const k of keys) {
    const e = await $.store.get(k)
    if (e && typeof e === 'object') entries.push(e as Entry)
  }
  return { entries, lead }
}
