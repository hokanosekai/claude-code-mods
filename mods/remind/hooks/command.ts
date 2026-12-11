// The /remind command: the user's own actions on reminders, so no $.ui.ask. Returns text (errors start with
// "remind: "); openPanel asks the wiring to open the panel, the text is the fallback when it is not placed.
import type { EngineInterface } from 'claude-code'

import { ID_RE, type Reminder, findActive, idText, newId, normalizeRepeat, normalizeResult, normalizeTitle, validateProject } from './model'
import { realPath } from './paths'
import { markDone, snooze } from './recur'
import { listText } from './render'
import { stateOf } from './select'
import { USER_ORIGINS } from './inject'
import { type Ctx, defaultCtx, load, mutate } from './store'
import { DAY, RESTORE_DAYS, durationIso, parseDuration, parseIso, parseWhen, toIso } from './time'

export const USAGE = [
  'usage:',
  '  /remind                                  open the panel',
  '  /remind list                             list all reminders',
  '  /remind add <when> <title> [--every 1m | --cron "<expr>"] [--lead 7d] [--here]',
  '  /remind done <id> [--end] [result]',
  '  /remind snooze <id> <+7d|date>',
  '  /remind rm <id>',
  '  /remind restore <id>',
  '<when>: ISO date, today, tomorrow or +3d, +2w, +6m',
].join('\n')

const fail = (m: string) => ({ text: `remind: ${m}` })

// Whitespace-separated words; double quotes group (and are dropped). An open quote is an error.
export function tokenize(s: string): string[] | { error: string } {
  const out: string[] = []
  let cur = ''
  let has = false
  let q = false
  for (const c of s) {
    if (c === '"') {
      q = !q
      has = true
    } else if (!q && /\s/.test(c)) {
      if (has) out.push(cur)
      cur = ''
      has = false
    } else {
      cur += c
      has = true
    }
  }
  if (q) return { error: 'unterminated quote' }
  if (has) out.push(cur)
  return out
}

const storeError = (k: string) =>
  k === 'tooNew' ? 'reminders.json is from a newer remind; update remind' : k === 'corrupt' ? 'reminders.json is corrupt; fix or move it' : 'cannot read reminders.json'

async function listAll($: EngineInterface, ctx: Ctx): Promise<string> {
  const loaded = await load($, ctx)
  const file = loaded.kind === 'ok' ? loaded.file : loaded.kind === 'missing' ? { version: 1 as const, reminders: [] } : null
  if (!file) return `remind: ${storeError(loaded.kind)}`
  const exists = new Set<string>()
  for (const p of new Set(file.reminders.map((r) => r.project).filter((x): x is string => x !== null))) {
    try {
      await $.fs.stat(p)
      exists.add(p)
    } catch {}
  }
  return listText(file, ctx.now(), ctx.local, 'all', null, (p) => exists.has(p))
}

type Opts = { every?: string; cron?: string; lead?: string; here: boolean }

function parseAdd(args: string[]): { when: string; title: string; o: Opts } | { error: string } {
  const [when, ...rest] = args
  if (when === undefined) return { error: 'add needs <when> and <title>' }
  const o: Opts = { here: false }
  const words: string[] = []
  for (let i = 0; i < rest.length; i++) {
    const t = rest[i]!
    if (t === '--here') {
      o.here = true
    } else if (t === '--every' || t === '--cron' || t === '--lead') {
      const key = t.slice(2) as 'every' | 'cron' | 'lead'
      const v = rest[++i]
      if (v === undefined) return { error: `${t} needs a value` }
      if (o[key] !== undefined) return { error: `${t} given twice` }
      o[key] = v
    } else if (t.startsWith('--')) {
      return { error: `unknown option ${t.slice(0, 20)}` }
    } else {
      words.push(t)
    }
  }
  if (o.every !== undefined && o.cron !== undefined) return { error: 'use either --every or --cron, not both' }
  return { when, title: words.join(' '), o }
}

async function add(args: string[], $: EngineInterface, ctx: Ctx) {
  const p = parseAdd(args)
  if ('error' in p) return fail(p.error)
  const L = ctx.local
  const now = ctx.now()
  const dueMs = parseWhen(p.when, now, L)
  if (dueMs === null) return fail(`invalid date "${p.when.slice(0, 40)}" (use ISO 8601, YYYY-MM-DD, today, +3d, +2w, +6m)`)
  const title = normalizeTitle(p.title)
  if (typeof title !== 'string') return fail(title.error)
  let lead: string | null = null
  if (p.o.lead !== undefined) {
    const d = parseDuration(p.o.lead)
    if (!d) return fail('invalid --lead (use 3d, 2w, 1m)')
    lead = durationIso(d)
  }
  const repeat = normalizeRepeat(p.o.every !== undefined ? { every: p.o.every } : p.o.cron !== undefined ? { cron: p.o.cron } : null, dueMs, L)
  if (repeat !== null && 'error' in repeat) return fail(repeat.error)
  let proj: string | null = null
  if (p.o.here) {
    const cwd = await $.session.cwd()
    const v = typeof cwd === 'string' && cwd !== '' ? validateProject(cwd) : { error: 'no working directory for --here' }
    if (typeof v !== 'string') return fail(v.error)
    const real = validateProject(await realPath($, v)) // where the folder really is, so scope matching meets it
    proj = typeof real === 'string' ? real : v
  }
  const res = await mutate(
    $,
    (f) => {
      const id = newId(new Set(f.reminders.map((r) => r.id)))
      const r: Reminder = {
        id, title, due: toIso(dueMs, L), lead, repeat, project: proj, snoozedUntil: null,
        created: toIso(now, L), createdBy: 'user', done: null, deleted: null, history: [],
      }
      return { file: { ...f, reminders: [...f.reminders, r] }, out: r }
    },
    ctx,
  )
  if ('error' in res) return fail(res.error)
  const r = res.out
  const warn = dueMs < now ? '\nwarning: due date is in the past' : ''
  return { text: `added ${r.id} "${r.title}", due ${r.due}, state ${stateOf(r, now, L).kind}${warn}` }
}

async function change(id: string, $: EngineInterface, ctx: Ctx, fn: (r: Reminder, f: Reminder[]) => Reminder | { error: string }, say: (r: Reminder) => string, any = false) {
  const res = await mutate(
    $,
    (f) => {
      const g = any ? findAny(f.reminders, id) : findActive(f.reminders, id)
      if ('error' in g) return g
      const next = fn(g.r, f.reminders)
      if ('error' in next) return next
      return { file: { ...f, reminders: f.reminders.map((x) => (x.id === g.r.id ? next : x)) }, out: next }
    },
    ctx,
  )
  return fail2(res, say)
}
const fail2 = (res: { out: Reminder } | { error: string }, say: (r: Reminder) => string) => ('error' in res ? fail(res.error) : { text: say(res.out) })

// Any reminder that is not deleted (done ones included): unknown or deleted -> unknown.
function findAny(rs: Reminder[], id: string): { r: Reminder } | { error: string } {
  const r = rs.find((x) => x.id === id)
  return !r || r.deleted ? { error: `unknown reminder ${idText(id)}` } : { r }
}

const needId = (v: string | undefined): string | { error: string } =>
  v === undefined ? { error: 'missing id' } : ID_RE.test(v) ? v : { error: `unknown reminder ${idText(v)}` }


export async function runCommand($: EngineInterface, args: string, origin: { kind: string } | undefined, ctx: Ctx = defaultCtx()): Promise<{ text: string; openPanel?: boolean }> {
  if (!origin || !USER_ORIGINS.has(origin.kind)) return fail('this command is for the user')
  try {
    const toks = tokenize(args)
    if ('error' in toks) return fail(toks.error)
    const [sub, ...rest] = toks
    if (sub === undefined) return { text: await listAll($, ctx), openPanel: true }
    if (sub === 'list') return { text: await listAll($, ctx) }
    if (sub === 'add') return await add(rest, $, ctx)
    const L = ctx.local
    const now = ctx.now()
    if (sub === 'done' || sub === 'snooze' || sub === 'rm' || sub === 'restore') {
      const id = needId(rest[0])
      if (typeof id !== 'string') return fail(id.error)
      if (sub === 'done') {
        // --end closes a recurring series; the words after the id are the result of the check.
        const words = rest.slice(1)
        const end = words.includes('--end')
        const text = normalizeResult(words.filter((w) => w !== '--end').join(' '))
        if (typeof text !== 'string') return fail(text.error)
        const opts = { end, ...(text ? { result: text } : {}) }
        return await change(id, $, ctx, (r) => markDone(r, now, 'user', L, opts), (r) => (r.done ? `done ${r.id} "${r.title}"${end && r.repeat ? ', series ended' : ''}` : `done ${r.id} "${r.title}", next due ${r.due}`))
      }
      if (sub === 'snooze') {
        const until = rest[1] === undefined ? null : parseWhen(rest[1], now, L)
        if (until === null) return fail('snooze needs <+7d|date> (ISO 8601, YYYY-MM-DD, today, +3d, +2w, +1m)')
        return await change(id, $, ctx, (r) => snooze(r, until, now, L), (r) => `snoozed ${r.id} "${r.title}" until ${r.snoozedUntil}`)
      }
      if (sub === 'rm')
        return await change(id, $, ctx, (r) => ({ ...r, deleted: toIso(now, L) }), (r) => `deleted ${r.id} "${r.title}" (restorable for 30 days)`, true)
      const res = await mutate<Reminder>(
        $,
        (f) => {
          const r = f.reminders.find((x) => x.id === id)
          if (!r) return { error: `unknown reminder ${id}` }
          if (!r.deleted) return { error: `${id} is not deleted` }
          const t = parseIso(r.deleted)
          if (t !== null && now - t > RESTORE_DAYS * DAY) return { error: `${id} was deleted more than ${RESTORE_DAYS} days ago, cannot restore` }
          const next: Reminder = { ...r, deleted: null }
          return { file: { ...f, reminders: f.reminders.map((x) => (x.id === id ? next : x)) }, out: next }
        },
        ctx,
      )
      return fail2(res, (r) => `restored ${r.id} "${r.title}"`)
    }
    return { text: `remind: unknown subcommand "${sub.slice(0, 20)}"\n${USAGE}` }
  } catch {
    return fail('internal error')
  }
}
