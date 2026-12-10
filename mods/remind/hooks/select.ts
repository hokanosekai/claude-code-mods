// Reminder states, judged by local day, and the selection of what applies to the current project.
import type { RemindFile, Reminder } from './model'
import { type Local, dayKey, daysBetween, parseDuration, parseIso, subDuration } from './time'

export type State =
  | { kind: 'overdue'; days: number }
  | { kind: 'due' }
  | { kind: 'upcoming'; dueMs: number }
  | { kind: 'later' }
  | { kind: 'snoozed'; untilMs: number }
  | { kind: 'done' }
  | { kind: 'deleted' }

export function stateOf(r: Reminder, now: number, L: Local): State {
  if (r.deleted) return { kind: 'deleted' }
  if (r.done) return { kind: 'done' }
  const today = dayKey(now, L)
  const dueMs = parseIso(r.due) ?? now
  const snoozeMs = r.snoozedUntil ? parseIso(r.snoozedUntil) : null
  // A snooze only counts past the due date: an earlier one hides nothing, the reminder keeps its own date.
  if (snoozeMs !== null && snoozeMs > dueMs) {
    const sk = dayKey(snoozeMs, L)
    if (today < sk) return { kind: 'snoozed', untilMs: snoozeMs }
    const days = daysBetween(sk, today)
    return days > 0 ? { kind: 'overdue', days } : { kind: 'due' }
  }
  const days = daysBetween(dayKey(dueMs, L), today)
  if (days > 0) return { kind: 'overdue', days }
  if (days === 0) return { kind: 'due' }
  const lead = r.lead ? parseDuration(r.lead) : null
  if (lead) {
    // Window opens on the local day `lead` before the due day.
    const from = subDuration(dueMs, lead, L)
    if (today >= dayKey(from, L)) return { kind: 'upcoming', dueMs }
  }
  return { kind: 'later' }
}

export function inScope(r: Reminder, cwd: string | null): boolean {
  if (r.project === null) return true
  if (cwd === null) return false
  return r.project === '/' || cwd === r.project || cwd.startsWith(r.project + '/')
}

const rank = (s: State) => (s.kind === 'overdue' ? 0 : s.kind === 'due' ? 1 : 2)

export function active(f: RemindFile, now: number, cwd: string | null, L: Local): { r: Reminder; s: State }[] {
  const out: { r: Reminder; s: State }[] = []
  for (const r of f.reminders) {
    if (!inScope(r, cwd)) continue
    const s = stateOf(r, now, L)
    if (s.kind === 'overdue' || s.kind === 'due' || s.kind === 'upcoming') out.push({ r, s })
  }
  return out.sort((a, b) => {
    const ra = rank(a.s)
    const rb = rank(b.s)
    if (ra !== rb) return ra - rb
    if (a.s.kind === 'overdue' && b.s.kind === 'overdue' && a.s.days !== b.s.days) return b.s.days - a.s.days
    if (a.s.kind === 'upcoming' && b.s.kind === 'upcoming' && a.s.dueMs !== b.s.dueMs) return a.s.dueMs - b.s.dueMs
    return a.r.id < b.r.id ? -1 : a.r.id > b.r.id ? 1 : 0
  })
}
