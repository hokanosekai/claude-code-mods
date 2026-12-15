// Session start claims the pending entry of a CREW_SCOPE session; a hand-started one may take the lead.
// Session end releases what the process held. Interactivity comes from SessionStartInput.isInteractive.
import type { Config } from './config'
import { EPHEMERAL, SLUG } from './config'
import { directoryLines, launchBlock, readRegistry } from './directory'
import { me, sessionFile } from './identity'
import { dropLeadIfMine, takeLead } from './lead'
import { claim, isMine, KEY, type Entry, type Owner } from './registry'
import { cas, SKIP } from './store'

// Identity taken at session start, reused at end: ps may not fit in the end budget.
let started: Owner | null = null
// Taken lazily once for a session that did not go through session.start (non-interactive): one ps, then reused.
let lazy: Promise<Owner> | null = null
export const resetStarted = () => void ((started = null), (lazy = null))
export const getStarted = (): Owner | null => started
export async function ownerOf($: any): Promise<Owner> {
  if (started) return started
  if (lazy) return lazy
  const p = me($)
  lazy = p
  p.catch(() => {
    if (lazy === p) lazy = null // a failed read is not cached
  })
  return p
}

// The brief, then who the peers are, computed now: a prompt.compose section can be filtered out by an org guard.
async function withPeers($: any, owner: Owner, brief: string, scope: string, cfg: Config | null, now: number): Promise<string> {
  if (cfg === null) return brief
  try {
    const { entries, lead } = await readRegistry($)
    return `${brief}\n\n${launchBlock(scope, directoryLines(entries, lead, cfg, now, { scope, isLead: lead ? isMine(lead, owner) : false }))}`
  } catch (err) {
    try {
      await $.ui.log(`crew: peers not added to the brief of ${scope} (${(err as Error)?.message ?? err})`)
    } catch {
      // the brief matters more than its log line
    }
    return brief
  }
}

export async function onSessionStart($: any, e: { isInteractive?: boolean }, cfg: Config | null, now: number): Promise<void> {
  if (e.isInteractive === false) return
  const scope = await $.env.get('CREW_SCOPE')
  const o = await me($)
  started = o
  if (scope && (SLUG.test(scope) || EPHEMERAL.test(scope))) {
    let reason = ''
    let brief = ''
    // The launch line carries a nonce in the env and the entry holds it: a session that merely inherited CREW_SCOPE does not match.
    const nonce = (await $.env.get('CREW_NONCE')) as string | undefined
    let cwd = ''
    try {
      cwd = String((await $.fs.stat(String(await $.session.cwd()), { resolve: true })).realPath ?? '')
    } catch {
      cwd = ''
    }
    const r = await cas<Entry>($, KEY.entry(scope), (cur) => {
      if (cur && cur.state === 'pending' && (!cur.nonce || cur.nonce !== nonce || cwd === '' || cur.cwd !== cwd)) return (reason = 'bad-nonce'), SKIP
      const c = claim(cur, o, true, now)
      if (!c.ok) return (reason = c.reason), SKIP
      reason = ''
      brief = c.entry.brief
      const { nonce: _used, ...rest } = c.entry
      return { ...rest, brief: '', trustWait: false }
    })
    if (!r.ok) {
      // A write that landed but reported the lock leaves the entry live with brief '' (rare, accepted).
      await $.ui.log(`crew: could not claim scope ${scope} (${r.reason})`)
      return
    }
    if (reason === '') {
      if (brief !== '') {
        try {
          await $.prompt.submit({ text: await withPeers($, o, brief, scope, cfg, now) })
        } catch (err) {
          await $.ui.log(`crew: brief of ${scope} not submitted (${(err as Error)?.message ?? err})`)
          await cas<Entry>($, KEY.entry(scope), (c) => (c && c.state === 'live' && isMine(c, o) && c.brief === '' ? { ...c, brief } : SKIP))
        }
      }
      return
    }
    if (reason === 'already-mine') return
    await $.ui.log(`crew: scope ${scope} not claimed (${reason}), treated as hand-started`)
  }
  if (cfg?.autoLead) await takeLead($, o, false, now)
}

export async function onSessionEnd($: any, e: { reason: string }, _now: number): Promise<void> {
  if (e.reason === 'clear' || e.reason === 'unload') return
  const t0 = await $.clock.now()
  const o = await endIdentity($)
  if (!o) {
    await $.ui.log('crew: session end without a usable identity, registry left as is')
    return
  }
  await dropLeadIfMine($, o, { attempts: 1 })
  const keys: string[] = (await $.store.keys()).filter((k: string) => k.startsWith(KEY.prefix))
  for (const k of keys) {
    if ((await $.clock.now()) - t0 > 1000) {
      await $.ui.log('crew: end cleanup cut short')
      return
    }
    const cur = (await $.store.get(k)) as Entry | undefined
    if (cur && cur.state === 'live' && isMine(cur, o)) {
      await cas<Entry>($, k, (c) => (c && c.state === 'live' && isMine(c, o) ? undefined : SKIP), { attempts: 1 })
    }
  }
}

// No ps here: the start identity when it is this process, else the session file's start time alone.
async function endIdentity($: any): Promise<Owner | null> {
  const raw = String((await $.process.hookEnv()).CLAUDE_PID ?? '')
  if (!/^[1-9]\d*$/.test(raw)) return null
  const pid = Number(raw)
  if (started && started.pid === pid) return started
  const f = await sessionFile($, pid)
  if (!f?.procStart) return null
  return { pid, procStart: `file:${f.procStart}`, sessionId: '', address: '' }
}
