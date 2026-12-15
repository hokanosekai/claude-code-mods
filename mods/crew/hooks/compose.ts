// The prompt section a registered crew session gets: who it is, the protocol, and the directory of its peers.
// Text only changes when the crew itself changes (no timestamps, sorted names).
import { underRoots, type Config } from './config'
import { ownerOf } from './lifecycle'
import { directoryLines, readRegistry } from './directory'
import { isMine, type Entry, type Lead, type Owner } from './registry'

export const SECTION_ID = 'crew:directory'
export const POINTER = 'Message other crew sessions with SendMessage by scope name (or `lead`). Start every message with a [crew:TYPE] header. The rules are in the skill /crew:crew-protocol.'

export type Who = { scope: string | null; isLead: boolean }

export function directorySection(entries: Entry[], lead: Lead | undefined, cfg: Config, who: Who, protocolText: string | null, now: number): string {
  const intro = who.scope && who.isLead ? `You are crew scope ${who.scope} and the crew lead.` : who.scope ? `You are crew scope ${who.scope}.` : 'You are the crew lead.'
  const protocol = protocolText !== null && cfg.protocol?.mode === 'replace' ? protocolText : protocolText !== null ? `${POINTER}\n\n${protocolText}` : POINTER
  const dir = directoryLines(entries, lead, cfg, now, who.isLead ? undefined : who)
  return [intro, protocol, ['Crew directory:', ...dir].join('\n')].join('\n\n')
}

const warned = new Set<string>()

export const MAX_PROTOCOL_BYTES = 8192

// The file is checked on its resolved path (a symlink out of roots and ~/.config is refused) and capped.
async function readProtocol($: any, cfg: Config): Promise<string | null> {
  if (!cfg.protocol) return null
  const file = cfg.protocol.file
  try {
    const st = await $.fs.stat(file, { resolve: true })
    const home = String((await $.env.get('HOME')) ?? '').replace(/\/+$/, '')
    const real = async (p: string): Promise<string | null> => {
      try {
        const r = (await $.fs.stat(p, { resolve: true })).realPath
        return typeof r === 'string' && r !== '' ? r : null
      } catch {
        return null
      }
    }
    const allowed = (await Promise.all([...cfg.roots, ...(home ? [`${home}/.config`] : [])].map(real))).filter((r): r is string => r !== null)
    if (!st.realPath || !underRoots(st.realPath, allowed)) throw new Error('resolves outside roots and ~/.config')
    if (typeof st.size !== 'number') throw new Error('size unknown')
    if (st.size > MAX_PROTOCOL_BYTES) throw new Error(`larger than ${MAX_PROTOCOL_BYTES} bytes`)
    const text = String(await $.fs.read(st.realPath))
    if (new TextEncoder().encode(text).length > MAX_PROTOCOL_BYTES) throw new Error(`larger than ${MAX_PROTOCOL_BYTES} bytes`)
    const t = text.trim()
    return t === '' ? null : t
  } catch (e) {
    if (!warned.has(file)) {
      warned.add(file)
      await $.ui.log(`crew: protocol file ${file} not used, default pointer instead (${e instanceof Error ? e.message : e})`)
    }
    return null
  }
}

// No ps: the cached start identity, the lead key and the entries read one by one.
export async function whoAmI($: any, owner: Owner): Promise<{ who: Who; entries: Entry[]; lead: Lead | undefined }> {
  const { entries, lead } = await readRegistry($)
  const mine = entries.find((e) => e.state === 'live' && isMine(e, owner))
  return { who: { scope: mine?.scope ?? null, isLead: lead ? isMine(lead, owner) : false }, entries, lead }
}

export async function onCompose($: any, e: unknown, next: (e: any) => Promise<{ sections: readonly any[] }>, ctx: { cfg: Config | null; now: number }): Promise<{ sections: readonly any[] }> {
  const res = await next(e)
  if (ctx.cfg === null) return res
  const owner = await ownerOf($)
  const { who, entries, lead } = await whoAmI($, owner)
  if (who.scope === null && !who.isLead) return res
  const text = directorySection(entries, lead, ctx.cfg, who, await readProtocol($, ctx.cfg), ctx.now)
  return { sections: [...res.sections.filter((s: any) => s.id !== SECTION_ID), { id: SECTION_ID, text, scope: 'session' }] }
}
