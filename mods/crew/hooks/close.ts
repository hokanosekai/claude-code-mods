// Closes a crew session in two phases, neither of which blocks: ask it to exit, and on a later call after 30 s
// send SIGTERM to the confirmed process.
import { KEY, type Entry, type Owner } from './registry'
import { startMatches } from './identity'
import { cas, listEntries, SKIP } from './store'

export type Caller = { kind: 'user' } | { kind: 'session'; owner: Owner; isLead: boolean; scope?: string }

const FORCE_AFTER_MS = 30_000

const base = (p: string) => p.slice(p.lastIndexOf('/') + 1)

// The process's command line must be claude (or the configured command), or node/bun running something named claude.
async function looksLikeClaude($: any, pid: number, command: string | undefined): Promise<boolean> {
  try {
    const r = await $.process.run(['ps', '-o', 'args=', '-p', String(pid)], { timeoutMs: 2000 })
    if (r.exitCode !== 0) return false
    const args = String(r.stdout ?? '').trim()
    const first = base(args.split(/\s+/)[0] ?? '')
    if (first === 'claude' || (command !== undefined && first === base(command))) return true
    return (first === 'node' || first === 'bun') && args.includes('claude')
  } catch {
    return false
  }
}

export async function close($: any, scope: string, caller: Caller, opts: { now: number; command?: string }): Promise<{ ok: boolean; message: string }> {
  const find = async () => (await listEntries($, opts.now)).find((e) => e.scope === scope)
  const entry = await find()
  if (!entry) return { ok: false, message: `${scope} is not running` }

  const allowed =
    caller.kind === 'user' || caller.isLead || (entry.kind === 'ephemeral' && caller.scope !== undefined && entry.spawner?.pid === caller.owner.pid && entry.spawner.procStart === caller.owner.procStart)
  if (!allowed) return { ok: false, message: `not allowed to close ${scope}` }

  if (entry.state === 'pending') {
    await cas<Entry>($, KEY.entry(scope), (cur) => (cur && cur.state === 'pending' && cur.pendingSince === entry.pendingSince ? undefined : SKIP))
    return { ok: true, message: `${scope} was still starting: reservation deleted` }
  }

  const owner = entry.owner!
  if (entry.closeRequestedAt === undefined) {
    const by = caller.kind === 'user' ? 'user' : (caller.scope ?? 'a session')
    if (owner.address) {
      try {
        await $.session.send({ to: owner.address, text: `[crew] close requested by ${by}: please finish your current step and exit with /exit.` })
      } catch (e) {
        await $.ui.log(`crew: close message to ${scope} failed (${e instanceof Error ? e.message : e})`)
      }
    }
    await cas<Entry>($, KEY.entry(scope), (cur) =>
      cur && cur.state === 'live' && cur.owner?.pid === owner.pid && cur.owner.procStart === owner.procStart && cur.closeRequestedAt === undefined ? { ...cur, closeRequestedAt: opts.now } : SKIP,
    )
    return { ok: true, message: `close requested for ${scope}; run it again after 30 s to force` }
  }

  const age = opts.now - entry.closeRequestedAt
  if (age < FORCE_AFTER_MS) return { ok: false, message: `close already requested ${Math.max(0, Math.floor(age / 1000))} s ago` }

  const cur = await find()
  if (!cur || cur.state !== 'live' || !cur.owner) return { ok: true, message: `${scope} closed` }
  const o = cur.owner
  if (!Number.isInteger(o.pid) || o.pid <= 1) return { ok: false, message: `${scope}: invalid pid, not killing` }
  if (o.procStart === '') return { ok: false, message: `cannot verify the process, not killing ${scope}` }
  if (!(await startMatches($, o.pid, o.procStart))) return { ok: false, message: `${scope}: pid reused, not killing` }
  if (!(await looksLikeClaude($, o.pid, opts.command))) return { ok: false, message: `process ${o.pid} is not claude, not killing` }
  await $.process.run(['kill', '-TERM', String(o.pid)])
  return { ok: true, message: `${scope} did not exit in time: sent SIGTERM to pid ${o.pid}` }
}
