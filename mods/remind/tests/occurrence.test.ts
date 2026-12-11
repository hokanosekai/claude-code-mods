// Occurrence status, the result of a check and ending a series: model, recurrence, render, tool, guard, command.
import { describe, expect, test } from 'claude-code/testing'

import { guard } from '../hooks/guard'
import { type Reminder, normalizeResult, parseFile, serializeFile } from '../hooks/model'
import { listText } from '../hooks/render'
import { lastOccurrence, markDone, occurrenceStatus } from '../hooks/recur'
import { PREFIX, runTool } from '../hooks/tools'
import { runCommand } from '../hooks/command'
import { parseIso } from '../hooks/time'
import { fixedLocal } from './locals'
import { file, port, world } from './harness'

const L = fixedLocal(0)
const NOW = parseIso('2026-12-10T10:00:00Z') as number // a Thursday
const ctx = { now: () => NOW, local: L }
const rem = (id: string, o: Partial<Reminder> = {}): Reminder => ({
  id, title: `title ${id}`, due: '2026-12-17T09:00:00+00:00', lead: null, repeat: { every: '1 week' }, project: null, snoozedUntil: null,
  created: '2026-01-01T09:00:00+00:00', createdBy: 'user', done: null, deleted: null, history: [], ...o,
})
const text = (...r: Reminder[]) => serializeFile({ version: 1, reminders: r })
const stored = (w: any): Reminder[] => (parseFile(file(w)!) as any).file.reminders
const mk = (...r: Reminder[]) => world({ 'reminders.json': text(...r) })
const run = (w: any, name: string, input: unknown) => runTool(name, input, port(w), ctx)
const entry = (done: string, by: 'user' | 'claude' = 'user', result?: string) => ({ done, by, ...(result ? { result } : {}) })

describe('occurrence status', () => {
  test('weekly: last occurrence is the Thursday 09:00 that just passed', () => {
    expect(lastOccurrence(rem('rweek'), NOW, L)).toBe(parseIso('2026-12-10T09:00:00Z'))
  })
  test('weekly overdue and not advanced: the pending occurrence is the boundary', () => {
    expect(lastOccurrence(rem('rweek', { due: '2026-12-03T09:00:00+00:00' }), NOW, L)).toBe(parseIso('2026-12-10T09:00:00Z'))
  })
  test('cron: latest match at or before now', () => {
    expect(lastOccurrence(rem('rcron', { repeat: { cron: '0 9 * * *' }, due: '2026-12-11T09:00:00+00:00' }), NOW, L)).toBe(parseIso('2026-12-10T09:00:00Z'))
  })
  test('no repeat: no status', () => {
    expect(occurrenceStatus(rem('rone0', { repeat: null }), NOW, L)).toBeNull()
  })
  test('done: an entry since the boundary, with who and what it found', () => {
    const r = rem('rweek', { history: [entry('2026-12-10T09:30:00+00:00', 'claude', 'all green')] })
    expect(occurrenceStatus(r, NOW, L)).toEqual({ done: true, ms: parseIso('2026-12-10T09:30:00Z'), by: 'claude', result: 'all green' })
  })
  test('an entry exactly at the boundary counts', () => {
    expect(occurrenceStatus(rem('rweek', { history: [entry('2026-12-10T09:00:00+00:00')] }), NOW, L)).toMatchObject({ done: true, by: 'user' })
  })
  test('not done: no history, or only an entry from an earlier occurrence', () => {
    expect(occurrenceStatus(rem('rweek'), NOW, L)).toEqual({ done: false })
    expect(occurrenceStatus(rem('rweek', { history: [entry('2026-12-09T20:00:00+00:00')] }), NOW, L)).toEqual({ done: false })
  })
  test('the latest entry decides, whatever the order of the file', () => {
    const r = rem('rweek', { history: [entry('2026-12-10T09:40:00+00:00', 'claude'), entry('2026-11-01T09:00:00+00:00', 'user')] })
    expect(occurrenceStatus(r, NOW, L)).toMatchObject({ done: true, by: 'claude' })
  })
  test('list shows the status row for a recurring reminder only', () => {
    const f = { version: 1 as const, reminders: [rem('rdone', { history: [entry('2026-12-10T09:30:00+00:00', 'claude', 'ok')] }), rem('rtodo'), rem('rone0', { repeat: null })] }
    const t = listText(f, NOW, L, 'all', null)
    expect(t).toContain('    status| ✓ done 10 Dec by claude: "ok"')
    expect(t).toContain('    status| ○ not done')
    expect(t.split('status|').length).toBe(3) // two status lines, none for the one-off
    expect(t).toContain('    done| 10 Dec 2026 by claude: "ok"')
  })
})

describe('result and end in markDone', () => {
  const r = rem('rweek', { due: '2026-12-10T09:00:00+00:00' })
  test('result is stored in the entry, absent key without it', () => {
    expect(markDone(r, NOW, 'claude', L, { result: 'fine' }).history).toEqual([{ done: '2026-12-10T10:00:00+00:00', by: 'claude', result: 'fine' }])
    expect('result' in markDone(r, NOW, 'claude', L).history[0]!).toBe(false)
    expect('result' in markDone(r, NOW, 'claude', L, { result: '' }).history[0]!).toBe(false)
  })
  test('end on a recurring one: entry recorded, done set, due unchanged', () => {
    const d = markDone(r, NOW, 'user', L, { end: true, result: 'retired' })
    expect(d.done).toBe('2026-12-10T10:00:00+00:00')
    expect(d.due).toBe(r.due)
    expect(d.history).toEqual([{ done: '2026-12-10T10:00:00+00:00', by: 'user', result: 'retired' }])
  })
  test('end on a one-off changes nothing', () => {
    const one = rem('rone0', { repeat: null })
    expect(markDone(one, NOW, 'user', L, { end: true })).toEqual(markDone(one, NOW, 'user', L))
  })
})

describe('result cleaning', () => {
  test('one line, no angle brackets, no invisible characters', () => {
    expect(normalizeResult(' disk <b>ok</b>\n​full ')).toBe('disk bok/b full')
  })
  test('200 characters pass, 201 fail', () => {
    expect(normalizeResult('a'.repeat(200))).toBe('a'.repeat(200))
    expect(normalizeResult('a'.repeat(201))).toEqual({ error: 'result must be at most 200 characters' })
  })
  test('empty after cleanup is empty, not an error', () => {
    expect(normalizeResult(' <> ')).toBe('')
  })
})

describe('parseFile history', () => {
  const doc = (history: unknown) => JSON.stringify({ version: 1, reminders: [{ ...rem('rweek'), history }] })
  const hist = (t: string) => ((parseFile(t) as any).file.reminders[0] as Reminder).history
  test('old entries without result stay valid', () => {
    expect(hist(doc([{ done: '2026-12-01T09:00:00+00:00', by: 'user' }]))).toEqual([{ done: '2026-12-01T09:00:00+00:00', by: 'user' }])
  })
  test('result is kept, cleaned and truncated; an empty one is dropped', () => {
    const h = hist(doc([
      { done: '2026-12-01T09:00:00+00:00', by: 'claude', result: 'ok <script>\nline' },
      { done: '2026-12-02T09:00:00+00:00', by: 'user', result: 'x'.repeat(300) },
      { done: '2026-12-03T09:00:00+00:00', by: 'user', result: ' <> ' },
    ]))
    expect(h[0]!.result).toBe('ok script line')
    expect(h[1]!.result).toBe('x'.repeat(200))
    expect('result' in h[2]!).toBe(false)
  })
  test('a result that is not a string is corrupt', () => {
    expect(parseFile(doc([{ done: '2026-12-01T09:00:00+00:00', by: 'user', result: 5 }]))).toEqual({ corrupt: 'reminder 0 has an invalid history' })
  })
  test('the file version stays 1', () => {
    expect(JSON.parse(text(rem('rweek'))).version).toBe(1)
  })
})

describe('remind_done tool', () => {
  const rec = () => rem('rrec0', { due: '2026-12-10T09:00:00+00:00' })
  test('result is stored and cleaned', async () => {
    const w = mk(rec())
    await run(w, 'remind_done', { id: 'rrec0', result: ' all <b>green</b>\n' })
    expect(stored(w)[0]!.history[0]).toEqual({ done: '2026-12-10T10:00:00+00:00', by: 'claude', result: 'all bgreen/b' })
    expect(stored(w)[0]!.done).toBeNull()
  })
  test('result over 200 characters is refused, nothing written', async () => {
    const w = mk(rec())
    const { result } = await run(w, 'remind_done', { id: 'rrec0', result: 'a'.repeat(201) })
    expect(result).toBe('remind: result must be at most 200 characters')
    expect(stored(w)[0]!.history).toEqual([])
  })
  test('bad types are refused', async () => {
    const w = mk(rec())
    expect((await run(w, 'remind_done', { id: 'rrec0', result: 3 })).result).toBe('remind: result must be a string')
    expect((await run(w, 'remind_done', { id: 'rrec0', end: 'yes' })).result).toBe('remind: end must be true or false')
  })
  test('end closes a recurring series', async () => {
    const w = mk(rec())
    const { result } = await run(w, 'remind_done', { id: 'rrec0', end: true, result: 'service retired' })
    const r = stored(w)[0]!
    expect(r.done).toBe('2026-12-10T10:00:00+00:00')
    expect(r.due).toBe('2026-12-10T09:00:00+00:00')
    expect(r.history).toEqual([{ done: '2026-12-10T10:00:00+00:00', by: 'claude', result: 'service retired' }])
    expect(result).toBe('done rrec0 "title rrec0", series ended')
  })
  test('end on a one-off is a plain done', async () => {
    const w = mk(rem('rone0', { repeat: null }))
    const { result } = await run(w, 'remind_done', { id: 'rone0', end: true })
    expect(result).toBe('done rone0 "title rone0"')
    expect(stored(w)[0]!.done).not.toBeNull()
    expect(stored(w)[0]!.history).toEqual([])
  })
})

describe('guard with result and end', () => {
  let seq = 0
  const call = async (w: any, input: object) => {
    let calls = 0
    const r = await guard(port(w), { tool: PREFIX + 'remind_done', tool_use_id: `oc${++seq}`, ...input }, async () => (calls++, 'passed'), ctx)
    return { r, calls }
  }
  const rec = () => rem('rg000', { due: '2026-12-10T09:00:00+00:00' })
  test('the question shows the result, end asks about the series', async () => {
    const w = mk(rec())
    w.answers = ['No', 'No']
    await call(w, { id: 'rg000', result: 'fine' })
    await call(w, { id: 'rg000', end: true, result: 'gone' })
    expect(w.asks[0]).toBe('Mark rg000 "title rg000" done? Next due: 17 Dec 2026 09:00 Result: "fine"')
    expect(w.asks[1]).toBe('End rg000 "title rg000" for good? The series stops, no next occurrence. Result: "gone"')
  })
  test('invalid result denies without asking', async () => {
    const w = mk(rec())
    const { r, calls } = await call(w, { id: 'rg000', result: 'a'.repeat(201) })
    expect(r).toEqual({ deny: 'remind: result must be at most 200 characters' })
    expect(calls).toBe(0)
    expect(w.asks).toEqual([])
  })
})

describe('/remind done', () => {
  const user = { kind: 'composer' }
  test('result words and --end', async () => {
    const w = mk(rem('rcmd0', { due: '2026-12-10T09:00:00+00:00' }), rem('rcmd1', { due: '2026-12-10T09:00:00+00:00' }))
    const a = await runCommand(port(w), 'done rcmd0 backup verified', user, ctx)
    expect(a.text).toContain('next due')
    expect(stored(w)[0]!.history[0]!.result).toBe('backup verified')
    const b = await runCommand(port(w), 'done rcmd1 --end "no longer needed"', user, ctx)
    expect(b.text).toBe('done rcmd1 "title rcmd1", series ended')
    expect(stored(w)[1]!.done).not.toBeNull()
    expect(stored(w)[1]!.history[0]!.result).toBe('no longer needed')
  })
})
