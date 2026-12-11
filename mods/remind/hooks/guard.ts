// Confirmation guard for remind_done, remind_update and remind_delete, in code: a tool description alone can be
// bypassed by prompt injection. FAIL CLOSED: a hook that throws is skipped and the call would go through, so
// every path that is not an explicit "Yes" returns a deny, with our own text, never the engine's.
// A "Yes" also records an approval (tools.ts approve) that onToolRun requires before it mutates anything.
// This file reads tools.ts values only inside functions: the two modules import each other.
import type { EngineInterface } from 'claude-code'

import { type Reminder, findActive, idText } from './model'
import { markDone, update } from './recur'
import { type Ctx, defaultCtx, load } from './store'
import { type Local, parseIso } from './time'
import { PREFIX, UPDATE_FIELDS, approve, callArgs, prepareDone, prepareUpdate } from './tools'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const pad = (n: number) => String(n).padStart(2, '0')

export const needed = (tool: string, id: string) =>
  tool === PREFIX + 'remind_update'
    ? 'confirmation needed: ask the user to confirm this change in an interactive session'
    : `confirmation needed: ask the user to run /remind ${tool === PREFIX + 'remind_delete' ? 'rm' : 'done'} ${id}`

type Verdict = { deny: string } | { allow: true }
type Ev = { tool: string } & Record<string, unknown>

const when = (ms: number, L: Local) => {
  const p = L.parts(ms)
  return `${p.d} ${MONTHS[p.mo - 1]} ${p.y} ${pad(p.h)}:${pad(p.mi)}`
}
// The user confirms what they read: up to 200 characters of a value, then how many more there are.
const PREVIEW = 200
const quote = (s: string) => {
  const cs = [...s]
  return JSON.stringify(cs.slice(0, PREVIEW).join('')) + (cs.length > PREVIEW ? ` (+${cs.length - PREVIEW} more)` : '')
}

// One field as the user will see it: the stored value, normalized as the run will apply it.
function show(k: (typeof UPDATE_FIELDS)[number], r: Reminder, L: Local): string {
  const v = r[k]
  if (v === null || v === undefined) return 'none'
  if (k === 'due') return when(parseIso(r.due) ?? 0, L)
  if (typeof v === 'string') return quote(v)
  return quote(JSON.stringify(v))
}

async function decide($: EngineInterface, e: Ev, ctx: Ctx, stamp: () => Promise<number>): Promise<Verdict> {
  const args = callArgs(e)
  const id = idText(args.id)
  const fallback = { deny: needed(e.tool, id) }
  if (typeof e.tool_use_id !== 'string' || e.tool_use_id === '') return fallback // no id, no approval to record
  const loaded = await load($, ctx)
  if (loaded.kind === 'missing') return { deny: `unknown reminder ${id}` }
  if (loaded.kind !== 'ok') return fallback
  const g = findActive(loaded.file.reminders, args.id)
  if ('error' in g) return { deny: g.error.replace(/^\S+ is already done$/, 'already done') }
  const r = g.r
  const L = ctx.local
  const who = `${r.id} ${JSON.stringify(r.title)}`
  let q: string
  if (e.tool === PREFIX + 'remind_done') {
    // Accepted limitation: the "Next due" preview is computed now, at ask time; the run computes it again.
    const prep = prepareDone(args)
    if ('error' in prep) return { deny: `remind: ${prep.error}` }
    const res = prep.result === undefined ? '' : ` Result: ${quote(prep.result)}`
    const next = r.repeat && !prep.end ? markDone(r, ctx.now(), 'user', L) : null
    q =
      r.repeat && prep.end
        ? `End ${who} for good? The series stops, no next occurrence.${res}`
        : next && !next.done
          ? `Mark ${who} done? Next due: ${when(parseIso(next.due) ?? 0, L)}${res}`
          : `Mark ${who} done?${res}`
  } else if (e.tool === PREFIX + 'remind_update') {
    const prep = await prepareUpdate(args, $, L)
    if ('error' in prep) return { deny: `remind: ${prep.error}` }
    const next = update(r, prep.patch, L)
    if ('error' in next) return { deny: `remind: ${next.error}` }
    const changes = UPDATE_FIELDS.filter((k) => prep.patch[k] !== undefined).map((k) => `${k} ${show(k, r, L)} -> ${show(k, next, L)}`)
    q = `Change ${who}: ${changes.join(', ')}?`
  } else if (e.tool === PREFIX + 'remind_delete') {
    q = `Delete ${who}? It stays restorable for 30 days.`
  } else return fallback
  const answer = await $.ui.ask(q, ['Yes', 'No'])
  if (answer !== 'Yes') return { deny: 'user declined' }
  // Stamped after the answer: a user who takes minutes to answer must not use up the approval's lifetime.
  return approve(e, await stamp()) ? { allow: true } : fallback
}

// next(e) is called at most once, and only after an explicit "Yes". `ctx` is for tests; the engine never passes it
// (attach wraps this in a closure that passes undefined).
export async function guard($: EngineInterface, e: Ev, next: (e: any) => unknown, ctx?: Ctx): Promise<unknown> {
  let v: Verdict
  try {
    const c = ctx ?? (await (async () => {
      const t = await $.clock.now()
      return { ...defaultCtx(), now: () => t }
    })())
    const stamp = ctx ? async () => ctx.now() : () => Promise.resolve().then(() => $.clock.now()).catch(() => Date.now())
    v = await decide($, e, c, stamp)
  } catch {
    let id = 'id'
    try {
      id = idText(callArgs(e).id)
    } catch {}
    v = { deny: needed(String(e?.tool), id) }
  }
  return 'deny' in v ? v : next(e)
}
