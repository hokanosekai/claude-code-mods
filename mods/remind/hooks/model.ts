// Pure model of the reminders file: types plus validation and normalization used by store, tools and command.
import { parseCron } from './cron'
import { type Local, DAY, RESTORE_DAYS, parseDuration, parseIso } from './time'

export type By = 'user' | 'claude'
export type Repeat =
  | { every: string; anchorDay?: number } // every: "<N> day|week|month", N >= 1
  | { cron: string }
export type Reminder = {
  id: string // /^r[a-z0-9]{4}$/
  title: string // normalized, 1..120 chars
  note?: string
  due: string // ISO 8601 with offset
  lead: string | null // ISO duration P<n>D | P<n>W | P<n>M
  repeat: Repeat | null
  project: string | null // absolute, resolved, no trailing slash
  snoozedUntil: string | null
  created: string
  createdBy: By
  done: string | null
  deleted: string | null
  history: { done: string; by: By; result?: string }[] // result: what the check found, 1..200 chars
}
export type RemindFile = { version: 1; reminders: Reminder[] }
export const FILE_VERSION = 1

const err = (error: string) => ({ error })

// Titles reach Claude's context daily: one line, no angle brackets, bounded length.
// Invisible characters beyond Cc/Cf: private use, surrogates, unassigned, default-ignorable, Hangul fillers, braille blank.
const INVISIBLE = /[\p{Co}\p{Cs}\p{Cn}\p{Default_Ignorable_Code_Point}\u115F\u1160\u3164\uFFA0\u2800]/gu

function cleanTitle(s: string): string {
  const pass = (x: string) =>
    x
      .normalize('NFKC')
      .replace(/[\r\n\t\v\f\u0085\u2028\u2029]/g, ' ')
      .replace(/[\p{Cc}\p{Cf}]/gu, '')
      .replace(INVISIBLE, '')
      .replace(/[<>]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
  // A second pass makes the result a fixed point (normalization can recompose or reveal characters).
  return pass(pass(s))
}

export function normalizeTitle(s: string): string | { error: string } {
  const t = cleanTitle(s)
  if (t.length < 1 || t.length > 120) return err('title must be 1 to 120 characters after cleanup')
  return t
}

// The result of a check, stored in a history entry: cleaned like a title, at most 200 characters. '' means none.
export const RESULT_MAX = 200
export function normalizeResult(s: string): string | { error: string } {
  const t = cleanTitle(s)
  if (t.length > RESULT_MAX) return err(`result must be at most ${RESULT_MAX} characters`)
  return t
}

// Notes are multi-line but get the same treatment otherwise.
function cleanNote(s: string): string {
  const pass = (x: string) =>
    x
      .normalize('NFKC')
      .replace(/\r\n?|[\u2028\u2029]/g, '\n')
      .replace(/\t/g, ' ')
      .replace(/[\p{Cf}]/gu, '')
      .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, '')
      .replace(INVISIBLE, '')
      .replace(/[<>]/g, '')
      .trim()
  return pass(pass(s))
}

export function normalizeNote(s: string): string | { error: string } {
  const t = cleanNote(s)
  if (t.length > 2000) return err('note must be at most 2000 characters')
  return t
}

const ID_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789'

export function newId(taken: Set<string>, rand: () => number = Math.random): string {
  for (let i = 0; i < 1000; i++) {
    let id = 'r'
    for (let j = 0; j < 4; j++) id += ID_CHARS[Math.min(35, Math.floor(rand() * 36))]
    if (!taken.has(id)) return id
  }
  throw new Error('could not generate a free reminder id')
}

export function validateProject(p: string): string | { error: string } {
  if (!p.startsWith('/')) return err('project must be an absolute path')
  if (p.length > 4096) return err('project path too long')
  const flat = p.replace(/ /g, '')
  if (/[\p{Cc}\p{Cf}\p{Z}<>]/u.test(flat) || flat.replace(INVISIBLE, '') !== flat) return err('project path has forbidden characters')
  if (p.split('/').includes('..')) return err('project path must not contain ..')
  const q = p.replace(/\/{2,}/g, '/')
  return q.length > 1 ? q.replace(/\/$/, '') : q
}

export const ID_RE = /^r[a-z0-9]{4}$/
// Only a well-formed id is echoed back: the text goes to Claude (and the user), never raw input.
export const idText = (id: unknown): string => (typeof id === 'string' && ID_RE.test(id) ? id : 'id')

// Active reminder by id: unknown or deleted -> unknown, done -> already done.
export function findActive(reminders: Reminder[], id: unknown): { r: Reminder } | { error: string } {
  if (typeof id !== 'string' || !ID_RE.test(id)) return { error: `unknown reminder ${idText(id)}` }
  const r = reminders.find((x) => x.id === id)
  if (!r || r.deleted) return { error: `unknown reminder ${id}` }
  if (r.done) return { error: `${id} is already done` }
  return { r }
}

export function normalizeRepeat(r: unknown, dueMs: number, L: Local): Repeat | null | { error: string } {
  if (r === null || r === undefined) return null
  if (typeof r !== 'object' || Array.isArray(r)) return err('repeat must be an object')
  const o = r as Record<string, unknown>
  const keys = Object.keys(o)
  if (keys.length !== 1) return err('repeat takes exactly one of every or cron')
  if (keys[0] === 'every') {
    if (typeof o.every !== 'string') return err('repeat.every must be a string')
    const d = parseDuration(o.every)
    if (!d) return err(`invalid repeat.every "${o.every.slice(0, 40)}" (use 1d, 2w, 1m, 3 days, P1M)`)
    const every = `${d.n} ${d.unit}`
    return d.unit === 'month' ? { every, anchorDay: L.parts(dueMs).d } : { every }
  }
  if (keys[0] === 'cron') {
    if (typeof o.cron !== 'string') return err('repeat.cron must be a string')
    const c = parseCron(o.cron)
    if ('error' in c) return err(`invalid cron: ${c.error}`)
    return { cron: o.cron.trim() }
  }
  return err('repeat takes exactly one of every or cron')
}

// Truncate on code points so no lone surrogate survives; callers clean again afterwards.
const cut = (s: string, n: number) => [...s].slice(0, n).join('')

function validStoredRepeat(v: unknown): boolean {
  if (v === null) return true
  if (typeof v !== 'object' || Array.isArray(v)) return false
  const o = v as Record<string, unknown>
  if ('cron' in o) return typeof o.cron === 'string' && Object.keys(o).length === 1 && 'cron' in parseCron(o.cron)
  if (typeof o.every !== 'string') return false
  const d = parseDuration(o.every)
  if (!d || o.every !== `${d.n} ${d.unit}`) return false
  const keys = Object.keys(o).filter((k) => k !== 'every')
  if (keys.length === 0) return true
  return keys.length === 1 && keys[0] === 'anchorDay' && d.unit === 'month' && Number.isInteger(o.anchorDay) && (o.anchorDay as number) >= 1 && (o.anchorDay as number) <= 31
}

export function parseFile(text: string): { file: RemindFile } | { corrupt: string } | { tooNew: number } {
  let j: unknown
  try {
    j = JSON.parse(text)
  } catch (e) {
    return { corrupt: `invalid JSON: ${(e as Error).message}` }
  }
  if (typeof j !== 'object' || j === null || Array.isArray(j)) return { corrupt: 'not an object' }
  const o = j as Record<string, unknown>
  if (typeof o.version === 'number' && o.version > FILE_VERSION) return { tooNew: o.version }
  if (o.version !== 1) return { corrupt: 'unknown version' }
  if (!Array.isArray(o.reminders)) return { corrupt: 'reminders is not an array' }
  const seen = new Set<string>()
  for (const [i, x] of o.reminders.entries()) {
    const r = x as Record<string, unknown> | null
    if (typeof r !== 'object' || r === null) return { corrupt: `reminder ${i} is not an object` }
    if (typeof r.id !== 'string' || typeof r.title !== 'string' || typeof r.due !== 'string')
      return { corrupt: `reminder ${i} lacks id, title or due` }
    if (!/^r[a-z0-9]{4}$/.test(r.id)) return { corrupt: `reminder ${i} has an invalid id` }
    if (parseIso(r.due) === null) return { corrupt: `reminder ${i} has an invalid due` }
    const bad = (what: string) => ({ corrupt: `reminder ${i} has an invalid ${what}` })
    const iso = (v: unknown) => v === null || (typeof v === 'string' && parseIso(v) !== null)
    if (!(r.lead === null || (typeof r.lead === 'string' && /^P[1-9]\d{0,2}[DWM]$/.test(r.lead)))) return bad('lead')
    if (!validStoredRepeat(r.repeat)) return bad('repeat')
    if (r.project !== null) {
      const proj = typeof r.project === 'string' ? validateProject(r.project) : null
      if (typeof proj !== 'string') return bad('project')
      r.project = proj
    }
    if (r.repeat !== null && 'cron' in (r.repeat as object)) {
      const rp = r.repeat as { cron: string }
      rp.cron = rp.cron.trim()
    }
    if (typeof r.created !== 'string' || parseIso(r.created) === null) return bad('created')
    if (seen.has(r.id)) return { corrupt: `duplicate id ${r.id}` }
    seen.add(r.id)
    if (!iso(r.snoozedUntil)) return bad('snoozedUntil')
    if (!iso(r.done)) return bad('done')
    if (!iso(r.deleted)) return bad('deleted')
    if (r.createdBy !== 'user' && r.createdBy !== 'claude') return bad('createdBy')
    if (!Array.isArray(r.history)) return bad('history')
    for (const h of r.history as unknown[]) {
      const e = h as Record<string, unknown> | null
      if (typeof e !== 'object' || e === null || typeof e.done !== 'string' || parseIso(e.done) === null || (e.by !== 'user' && e.by !== 'claude'))
        return bad('history')
      // Repair in place, like titles: a stored result is cleaned and truncated, an empty one is dropped.
      if (e.result !== undefined) {
        if (typeof e.result !== 'string') return bad('history')
        const res = cleanTitle(cut(cleanTitle(e.result), RESULT_MAX))
        if (res === '') delete e.result
        else e.result = res
      }
    }
    // Repair in place: a hand-edited or synced file must never put a raw title in context.
    // An over-long stored title is truncated, an empty one is corrupt.
    const title = cleanTitle(cut(cleanTitle(r.title), 120))
    if (title.length < 1) return { corrupt: `reminder ${i} has an unusable title` }
    r.title = title
    if (r.note !== undefined) {
      if (typeof r.note !== 'string') return bad('note')
      const note = cleanNote(cut(cleanNote(r.note), 2000))
      if (note === '') delete r.note
      else r.note = note
    }
  }
  return { file: o as unknown as RemindFile }
}

export function serializeFile(f: RemindFile): string {
  return JSON.stringify(f, null, 2) + '\n'
}

export function purgeDeleted(f: RemindFile, now: number): RemindFile {
  const keep = (r: Reminder) => {
    if (!r.deleted) return true
    const t = parseIso(r.deleted)
    return t === null || now - t <= RESTORE_DAYS * DAY
  }
  return { ...f, reminders: f.reminders.filter(keep) }
}
