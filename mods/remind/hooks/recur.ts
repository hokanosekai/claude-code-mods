// Recurrence transitions: done, snooze, update. Pure; the caller persists the result.
import { nextCron, parseCron } from './cron'
import { type By, type Reminder, normalizeNote, normalizeRepeat, normalizeTitle, validateProject } from './model'
import { type Local, DAY, addDuration, durationIso, parseDuration, parseIso, toIso } from './time'

const err = (error: string) => ({ error })

// First occurrence of the fixed sequence anchored on r.due that falls strictly after afterMs (k = 0 is due itself).
export function nextOccurrence(r: Reminder, afterMs: number, L: Local): number | null {
  const rep = r.repeat
  if (!rep) return null
  if ('cron' in rep) {
    const c = parseCron(rep.cron)
    // Never before due: a due that is not a cron match must not be preceded by an earlier occurrence.
    return 'error' in c ? null : nextCron(c.cron, Math.max(afterMs, (parseIso(r.due) ?? afterMs + 1) - 1), L)
  }
  const d = parseDuration(rep.every)
  const base = parseIso(r.due)
  if (!d || base === null) return null
  const anchor = d.unit === 'month' ? (rep.anchorDay ?? L.parts(base).d) : undefined
  const at = (k: number) => addDuration(base, { n: k * d.n, unit: d.unit }, L, anchor)
  // Upper bound on the period (31-day months) so the estimate of k never overshoots; the loop only moves up.
  const period = d.n * (d.unit === 'day' ? 1 : d.unit === 'week' ? 7 : 31) * DAY
  let k = Math.max(0, Math.floor((afterMs - base) / period) - 1)
  while (at(k) <= afterMs) k++
  return at(k)
}

// opts.result is already normalized (normalizeResult). opts.end closes a recurring series: the entry is
// recorded and the reminder is done, with no next occurrence. On a one-off reminder end changes nothing; a
// result alone is still kept, as the reminder's only history entry.
export function markDone(r: Reminder, now: number, by: By, L: Local, opts: { result?: string; end?: boolean } = {}): Reminder {
  const entry = { done: toIso(now, L), by, ...(opts.result ? { result: opts.result } : {}) }
  if (!r.repeat) return { ...r, done: toIso(now, L), ...(opts.result ? { history: [...r.history, entry] } : {}) }
  if (opts.end) return { ...r, history: [...r.history, entry], done: toIso(now, L), snoozedUntil: null }
  const due = parseIso(r.due) ?? now
  const next = nextOccurrence(r, Math.max(now, due), L)
  // No further occurrence (a cron that never matches): the sequence is over, treat the reminder as finished.
  if (next === null) return { ...r, done: toIso(now, L), snoozedUntil: null }
  return {
    ...r,
    history: [...r.history, entry],
    due: toIso(next, L),
    snoozedUntil: null,
  }
}

// Latest occurrence of the sequence at or before now: the boundary of the occurrence that just ended (or that is
// pending, when due has passed). The sequence is the one anchored on r.due, extended backwards. Null without a
// recurrence or when none is found (a cron looked up over 5 years).
export function lastOccurrence(r: Reminder, now: number, L: Local): number | null {
  const rep = r.repeat
  if (!rep) return null
  if ('cron' in rep) {
    const c = parseCron(rep.cron)
    if ('error' in c) return null
    // Walk forward through windows that grow backwards from now; the last match of the first non-empty window wins.
    for (let span = DAY; span <= 366 * 5 * DAY; span *= 2) {
      let last: number | null = null
      for (let t = nextCron(c.cron, now - span - 1, L); t !== null && t <= now; t = nextCron(c.cron, t, L)) last = t
      if (last !== null) return last
    }
    return null
  }
  const d = parseDuration(rep.every)
  const base = parseIso(r.due)
  if (!d || base === null) return null
  const anchor = d.unit === 'month' ? (rep.anchorDay ?? L.parts(base).d) : undefined
  const at = (k: number) => addDuration(base, { n: k * d.n, unit: d.unit }, L, anchor)
  let k = 0
  if (base <= now) while (at(k + 1) <= now) k++
  else while (at(k) > now) k--
  return at(k)
}

// Status of a recurring reminder's current occurrence: done when a history entry is at or after the latest
// occurrence at or before now (the one that just ended, or the pending one), else not done. Done early or late,
// markDone moves due on, so an entry from before that boundary belongs to an older occurrence.
export type Status = { done: true; ms: number; by: By; result?: string } | { done: false }
export function occurrenceStatus(r: Reminder, now: number, L: Local): Status | null {
  if (!r.repeat) return null
  const b = lastOccurrence(r, now, L)
  let best: { ms: number; h: Reminder['history'][number] } | null = null
  for (const h of r.history) {
    const ms = parseIso(h.done)
    if (ms !== null && (best === null || ms >= best.ms)) best = { ms, h }
  }
  if (best === null || (b !== null && best.ms < b)) return { done: false }
  return { done: true, ms: best.ms, by: best.h.by, ...(best.h.result ? { result: best.h.result } : {}) }
}

export function snooze(r: Reminder, untilMs: number, now: number, L: Local): Reminder | { error: string } {
  if (untilMs <= now) return err('snooze must end in the future')
  return { ...r, snoozedUntil: toIso(untilMs, L) }
}

type Patch = Partial<Pick<Reminder, 'title' | 'note' | 'due' | 'lead' | 'repeat' | 'project'>>

export function update(r: Reminder, patch: Patch, L: Local): Reminder | { error: string } {
  const out: Reminder = { ...r }
  if (patch.title !== undefined) {
    const t = normalizeTitle(patch.title)
    if (typeof t !== 'string') return t
    out.title = t
  }
  if (patch.note !== undefined) {
    const n = normalizeNote(patch.note)
    if (typeof n !== 'string') return n
    if (n === '') delete out.note
    else out.note = n
  }
  let dueMs = parseIso(r.due)
  if (patch.due !== undefined) {
    const d = parseIso(patch.due)
    if (d === null) return err(`invalid due "${patch.due.slice(0, 40)}"`)
    out.due = toIso(d, L)
    if (d !== dueMs) out.snoozedUntil = null // the new date supersedes the snooze
    dueMs = d
  }
  if (dueMs === null) return err('reminder has an invalid due')
  if (patch.lead !== undefined) {
    if (patch.lead === null) out.lead = null
    else {
      const d = parseDuration(patch.lead)
      if (!d) return err(`invalid lead "${patch.lead.slice(0, 40)}"`)
      out.lead = durationIso(d)
    }
  }
  if (patch.project !== undefined) {
    if (patch.project === null) out.project = null
    else {
      const p = validateProject(patch.project)
      if (typeof p !== 'string') return p
      out.project = p
    }
  }
  if (patch.repeat !== undefined) {
    // Strip anchorDay: normalizeRepeat takes exactly one key and recomputes it from the due.
    const raw = patch.repeat && 'every' in patch.repeat ? { every: patch.repeat.every } : patch.repeat
    const rep = normalizeRepeat(raw, dueMs, L)
    if (rep !== null && 'error' in rep) return rep
    out.repeat = rep
  } else if (patch.due !== undefined && out.repeat && 'every' in out.repeat && parseDuration(out.repeat.every)?.unit === 'month') {
    out.repeat = { every: out.repeat.every, anchorDay: L.parts(dueMs).d }
  }
  return out
}
