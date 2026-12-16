// The status line: one `crew` entry under the prompt, from the registry. Cheap by design: no ps, no liveness check.
import { sessionFile } from './identity'
import { getStarted } from './lifecycle'
import type { Config } from './config'
import { exitIfRequested } from './exit'
import { exitIfIdle } from './idle'
import { isMine, KEY, type Entry, type Lead, type Owner } from './registry'

export const STATUS_MS = 20_000

// The start identity when it is this process, else the session file alone (no ps). Null: the line is cleared.
export async function who($: any): Promise<Owner | null> {
  const raw = String((await $.process.hookEnv()).CLAUDE_PID ?? '')
  if (!/^[1-9]\d*$/.test(raw)) return null
  const pid = Number(raw)
  const s = getStarted()
  if (s && s.pid === pid) return s
  const f = await sessionFile($, pid)
  return f?.procStart ? { pid, procStart: `file:${f.procStart}`, sessionId: '', address: '' } : null
}

export async function statusLine($: any): Promise<string> {
  const o = await who($)
  if (!o) return ''
  const lead = (await $.store.get(KEY.lead)) as Lead | undefined
  const hasLead = !!lead && typeof lead === 'object' && !!lead.owner
  const keys: string[] = (await $.store.keys()).filter((k: string) => k.startsWith(KEY.prefix))
  const live: Entry[] = []
  for (const k of keys) {
    const e = (await $.store.get(k)) as Entry | undefined
    if (e && e.state === 'live') live.push(e)
  }
  const mine = live.find((e) => isMine(e, o))
  if (hasLead && isMine(lead, o)) return mine ? `★ crew lead · ${mine.scope}` : '★ crew lead'
  if (mine) return `crew ${mine.scope}`
  if (!hasLead) return ''
  const theirs = live.find((e) => isMine(e, lead.owner))
  return `crew · lead: ${theirs ? theirs.scope : `pid ${lead.owner.pid}`}`
}

// Never throws; a failed refresh leaves the line as it was.
export async function refreshStatus($: any): Promise<void> {
  try {
    const text = await statusLine($)
    await $.ui.status(text === '' ? undefined : text)
  } catch {}
}

// One interval per module: a second session.start (a /clear) replaces it, never stacks it.
let ticker: { cancel: () => void } | null = null
export function armTicker($: any, cfgOf?: () => Promise<Config | null>): void {
  ticker?.cancel()
  ticker = $.clock.every(STATUS_MS, () => {
    void refreshStatus($)
    void exitIfRequested($)
    if (cfgOf) void cfgOf().then((cfg) => exitIfIdle($, cfg), () => {})
  })
}
export function stopTicker(): void {
  ticker?.cancel()
  ticker = null
}
