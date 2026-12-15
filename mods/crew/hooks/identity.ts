import type { Owner } from './registry'

export type SessionFile = { procStart?: string; sessionId?: string; address?: string }

const PS_TIMEOUT_MS = 2000

export async function configDir($: any): Promise<string> {
  const dir = await $.env.get('CLAUDE_CONFIG_DIR')
  if (dir) return dir
  const home = await $.env.get('HOME')
  if (!home) throw new Error('crew: no HOME')
  return `${home}/.claude`
}

// ~/.claude/sessions/<pid>.json is an engine internal: every field optional, any problem answers null.
export async function sessionFile($: any, pid: number): Promise<SessionFile | null> {
  try {
    const dir = await configDir($)
    const raw = await $.fs.read(`${dir}/sessions/${pid}.json`)
    const j = JSON.parse(String(raw))
    if (j === null || typeof j !== 'object' || Array.isArray(j)) return null
    const out: SessionFile = {}
    if (typeof j.procStart === 'string') out.procStart = j.procStart
    else if (typeof j.procStart === 'number') out.procStart = String(j.procStart)
    if (typeof j.sessionId === 'string') out.sessionId = j.sessionId
    if (typeof j.messagingSocketPath === 'string' && j.messagingSocketPath !== '') out.address = `uds:${j.messagingSocketPath}`
    return out
  } catch {
    return null
  }
}

// Never reads /proc (refused by the engine). Start times from the two sources are not comparable, so a stored
// procStart is tagged with its source: `file:<value>` or `ps:<value>`.
async function psStart($: any, pid: number): Promise<string | null> {
  try {
    const r = await $.process.run(['ps', '-o', 'lstart=', '-p', String(pid)], { timeoutMs: PS_TIMEOUT_MS })
    const out = String(r.stdout ?? '').trim()
    return r.exitCode === 0 && out !== '' ? out : null
  } catch {
    return null
  }
}

export async function procStartOf($: any, pid: number): Promise<string | null> {
  const f = await sessionFile($, pid)
  if (f?.procStart) return `file:${f.procStart}`
  const s = await psStart($, pid)
  return s === null ? null : `ps:${s}`
}

export async function me($: any): Promise<Owner> {
  const env = await $.process.hookEnv()
  const raw = String(env.CLAUDE_PID ?? '')
  if (!/^[1-9]\d*$/.test(raw)) throw new Error('crew: no CLAUDE_PID')
  const pid = Number(raw)
  const sessionId = String(await $.session.id())
  const f = await sessionFile($, pid)
  let procStart = ''
  if (f?.procStart) procStart = `file:${f.procStart}`
  else {
    const s = await psStart($, pid)
    if (s !== null) procStart = `ps:${s}`
  }
  return { pid, procStart, sessionId, address: f?.address ?? '' }
}

// Re-reads the start time from the source the stored tag names and compares like with like.
export async function startMatches($: any, pid: number, stored: string): Promise<boolean> {
  if (stored.startsWith('file:')) {
    const f = await sessionFile($, pid)
    return f?.procStart !== undefined && f.procStart === stored.slice(5)
  }
  if (stored.startsWith('ps:')) {
    const s = await psStart($, pid)
    return s !== null && s === stored.slice(3)
  }
  return false
}
