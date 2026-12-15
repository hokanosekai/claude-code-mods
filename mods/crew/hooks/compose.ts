// The prompt section a registered crew session gets: who it is, the protocol, and the directory of its peers.
// Text only changes when the crew itself changes (no timestamps, sorted names).
import type { Config } from './config'
import { me } from './identity'
import { getStarted } from './lifecycle'
import { isExpired, isMine, KEY, type Entry, type Lead, type Owner } from './registry'

export const SECTION_ID = 'crew:directory'
export const POINTER = 'Message other crew sessions with SendMessage by scope name (or `lead`). Start every message with a [crew:TYPE] header. The rules are in the skill /crew:crew-protocol.'

export type Who = { scope: string | null; isLead: boolean }

const firstLine = (s: string, max = 80): string => {
  const l = (s.split('\n').find((x) => x.trim() !== '') ?? '').trim()
  return l.length > max ? l.slice(0, max - 3) + '...' : l
}

export function directorySection(entries: Entry[], lead: Lead | undefined, cfg: Config, who: Who, protocolText: string | null, now: number): string {
  const intro = who.scope && who.isLead ? `You are crew scope ${who.scope} and the crew lead.` : who.scope ? `You are crew scope ${who.scope}.` : 'You are the crew lead.'
  const protocol = protocolText !== null && cfg.protocol?.mode === 'replace' ? protocolText : protocolText !== null ? `${POINTER}\n\n${protocolText}` : POINTER
  const live = entries.filter((e) => !isExpired(e, now))
  const byScope = new Map(live.map((e) => [e.scope, e]))
  const names = [...new Set([...Object.keys(cfg.scopes), ...live.filter((e) => e.kind === 'ephemeral').map((e) => e.scope)])].sort()
  const lines = names.map((n) => {
    const e = byScope.get(n)
    const state = e ? (e.state === 'live' ? 'live' : 'starting') : 'stopped'
    const brief = cfg.scopes[n]?.brief ?? e?.brief ?? ''
    const text = brief !== '' ? firstLine(brief) : e?.kind === 'ephemeral' ? 'ephemeral session' : ''
    return `- ${n} (${state})${text ? ` - ${text}` : ''}`
  })
  const leadLine = `- lead (${lead?.owner?.address ? 'live' : 'none'}) - coordinates the crew and talks to the person`
  return [intro, protocol, ['Crew directory:', leadLine, ...lines].join('\n')].join('\n\n')
}

const warned = new Set<string>()

async function readProtocol($: any, cfg: Config): Promise<string | null> {
  if (!cfg.protocol) return null
  try {
    const t = String(await $.fs.read(cfg.protocol.file)).trim()
    return t === '' ? null : t
  } catch (e) {
    if (!warned.has(cfg.protocol.file)) {
      warned.add(cfg.protocol.file)
      await $.ui.log(`crew: protocol file ${cfg.protocol.file} not readable, using the default (${e instanceof Error ? e.message : e})`)
    }
    return null
  }
}

// No ps: the cached start identity, the lead key and the entries read one by one.
export async function whoAmI($: any, owner: Owner): Promise<{ who: Who; entries: Entry[]; lead: Lead | undefined }> {
  const leadRaw = await $.store.get(KEY.lead)
  const lead = leadRaw && typeof leadRaw === 'object' && leadRaw.owner ? (leadRaw as Lead) : undefined
  const keys: string[] = (await $.store.keys()).filter((k: string) => k.startsWith(KEY.prefix))
  const entries: Entry[] = []
  for (const k of keys) {
    const e = await $.store.get(k)
    if (e && typeof e === 'object') entries.push(e as Entry)
  }
  const mine = entries.find((e) => e.state === 'live' && isMine(e, owner))
  return { who: { scope: mine?.scope ?? null, isLead: lead ? isMine(lead, owner) : false }, entries, lead }
}

export async function onCompose($: any, e: unknown, next: (e: any) => Promise<{ sections: readonly any[] }>, ctx: { cfg: Config | null; now: number }): Promise<{ sections: readonly any[] }> {
  const res = await next(e)
  if (ctx.cfg === null) return res
  const owner = getStarted() ?? (await me($))
  const { who, entries, lead } = await whoAmI($, owner)
  if (who.scope === null && !who.isLead) return res
  const text = directorySection(entries, lead, ctx.cfg, who, await readProtocol($, ctx.cfg), ctx.now)
  return { sections: [...res.sections.filter((s: any) => s.id !== SECTION_ID), { id: SECTION_ID, text, scope: 'session' }] }
}
