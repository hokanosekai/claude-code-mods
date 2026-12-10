import { describe, expect, test } from 'claude-code/testing'

import { runCommand, tokenize } from '../hooks/command'
import { type Reminder, parseFile, serializeFile } from '../hooks/model'
import { parseIso } from '../hooks/time'
import { fixedLocal } from './locals'
import { file, port, world } from './harness'

const L = fixedLocal(0)
const NOW = parseIso('2026-12-10T10:00:00Z') as number
const ctx = (now = NOW) => ({ now: () => now, local: L })
const rem = (id: string, o: Partial<Reminder> = {}): Reminder => ({
  id, title: `title ${id}`, due: '2026-12-20T09:00:00+00:00', lead: null, repeat: null, project: null, snoozedUntil: null,
  created: '2026-01-01T09:00:00+00:00', createdBy: 'user', done: null, deleted: null, history: [], ...o,
})
const mk = (...r: Reminder[]) => world({ 'reminders.json': serializeFile({ version: 1, reminders: r }) })
const stored = (w: any): Reminder[] => (parseFile(file(w)!) as any).file.reminders
const run = (w: any, args: string, now = NOW) => runCommand(port(w), args, { kind: 'composer' }, ctx(now))

describe('command', () => {
  test('tokenize quotes', () => {
    expect(tokenize('a "b c" d')).toEqual(['a', 'b c', 'd'])
    expect('error' in (tokenize('a "b') as any)).toBe(true)
  })
  test('--here stores the real path of the cwd', async () => {
    const w = world({}, { real: { '/work': '/real/work' } })
    await run(w, 'add +1d Pay --here')
    expect(stored(w)[0]!.project).toBe('/real/work')
  })
  test('add parses every, lead, here', async () => {
    const w = world()
    const { text } = await run(w, 'add +6m Rotate  the disk --every 1m --lead 7d --here')
    const [r] = stored(w)
    expect(r!.title).toBe('Rotate the disk')
    expect(r!.createdBy).toBe('user')
    expect(r!.repeat).toEqual({ every: '1 month', anchorDay: 10 })
    expect(r!.lead).toBe('P7D')
    expect(r!.project).toBe('/work')
    expect(r!.due).toBe('2027-06-10T10:00:00+00:00')
    expect(text).toContain(r!.id)
    expect(text).not.toContain('warning')
  })
  test('add quoted cron', async () => {
    const w = world()
    await run(w, 'add 2026-12-25 Backup --cron "0 9 * * 1"')
    expect(stored(w)[0]!.repeat).toEqual({ cron: '0 9 * * 1' })
  })
  test('every with cron is an error, nothing written', async () => {
    const w = world()
    const { text } = await run(w, 'add +1d x --every 1d --cron "0 9 * * 1"')
    expect(text).toMatch(/^remind: /)
    expect(file(w)).toBeUndefined()
  })
  test('unknown subcommand gives usage', async () => {
    const { text } = await run(world(), 'frobnicate')
    expect(text).toMatch(/^remind: /)
    expect(text).toContain('/remind restore <id>')
  })
  test('done unknown id: error, file unchanged', async () => {
    const w = mk(rem('rabcd'))
    const before = file(w)
    const { text } = await run(w, 'done rzzzz')
    expect(text).toBe('remind: unknown reminder rzzzz')
    expect(file(w)).toBe(before)
  })
  test('done by user, snooze', async () => {
    const w = mk(rem('rabcd'), rem('refgh', { repeat: { every: '1 week' } }))
    await run(w, 'done rabcd')
    expect(stored(w)[0]!.done).not.toBeNull()
    await run(w, 'done refgh')
    expect(stored(w)[1]!.history[0]!.by).toBe('user')
    const r = await run(w, 'snooze refgh +7d')
    expect(r.text).toContain('snoozed')
    expect(stored(w)[1]!.snoozedUntil).toBe('2026-12-17T10:00:00+00:00')
  })
  test('rm then list hides it, restore within 30 days', async () => {
    const w = mk(rem('rabcd'))
    await run(w, 'rm rabcd')
    expect(stored(w)[0]!.deleted).not.toBeNull()
    expect((await run(w, 'list')).text).not.toContain('title rabcd')
    const later = NOW + 29 * 86400000
    expect((await run(w, 'restore rabcd', later)).text).toContain('restored')
    expect(stored(w)[0]!.deleted).toBeNull()
    expect((await run(w, 'list')).text).toContain('title rabcd')
  })
  test('restore after 31 days is an error', async () => {
    const w = mk(rem('rabcd', { deleted: '2026-12-10T10:00:00+00:00' }))
    const before = file(w)
    const { text } = await run(w, 'restore rabcd', NOW + 31 * 86400000)
    expect(text).toMatch(/^remind: /)
    expect(file(w)).toBe(before)
  })
  test('past date add warns', async () => {
    const w = world()
    const { text } = await run(w, 'add 2026-01-01 old thing')
    expect(text).toContain('warning: due date is in the past')
    expect(stored(w)).toHaveLength(1)
  })
  test('list and bare command', async () => {
    const w = mk(rem('rabcd'))
    const l = await run(w, 'list')
    expect(l.text).toContain('title rabcd')
    expect(l.openPanel).toBeUndefined()
    const b = await run(w, '')
    expect(b.openPanel).toBe(true)
    expect(b.text).toContain('title rabcd')
  })
  test('origin gate refuses everything but the user origins', async () => {
    for (const kind of ['plugin', 'peer', 'scheduled-trigger', 'channel', 'unclassified', undefined]) {
      const w = mk(rem('rabcd'))
      const before = file(w)
      for (const a of ['list', '', 'rm rabcd', 'done rabcd', 'add +1d x']) {
        const r = await runCommand(port(w), a, kind === undefined ? undefined : { kind }, ctx())
        expect(r).toEqual({ text: 'remind: this command is for the user' })
      }
      expect(file(w)).toBe(before)
    }
    for (const kind of ['composer', 'bridge', 'sdk']) {
      const r = await runCommand(port(mk(rem('rabcd'))), 'list', { kind }, ctx())
      expect(r.text).toContain('title rabcd')
    }
  })
  test('title made only of flags is an error, no write', async () => {
    const w = world()
    expect((await run(w, 'add +1d --here')).text).toMatch(/^remind: /)
    expect(file(w)).toBeUndefined()
  })
  test('flags before title words', async () => {
    const w = world()
    await run(w, 'add +1d --lead 2d --here Pay rent')
    expect(stored(w)[0]!.title).toBe('Pay rent')
    expect(stored(w)[0]!.lead).toBe('P2D')
  })
  test('invalid lead', async () => {
    const w = world()
    expect((await run(w, 'add +1d x --lead soon')).text).toMatch(/^remind: invalid --lead/)
    expect(file(w)).toBeUndefined()
  })
  test('unknown id on rm, snooze, restore writes nothing', async () => {
    const w = mk(rem('rabcd'))
    const before = file(w)
    for (const a of ['rm rzzzz', 'snooze rzzzz +3d', 'restore rzzzz']) expect((await run(w, a)).text).toBe('remind: unknown reminder rzzzz')
    expect(file(w)).toBe(before)
  })
  test('snooze in the past is an error', async () => {
    const w = mk(rem('rabcd'))
    const before = file(w)
    expect((await run(w, 'snooze rabcd 2026-01-01')).text).toMatch(/^remind: /)
    expect(file(w)).toBe(before)
  })
  test('restore on an undeleted reminder is an error', async () => {
    const w = mk(rem('rabcd'))
    expect((await run(w, 'restore rabcd')).text).toMatch(/^remind: /)
  })
  test('restore at exactly 30 days works, 30 days + 1 ms does not', async () => {
    const del = '2026-12-10T10:00:00+00:00'
    const w = mk(rem('rabcd', { deleted: del }))
    expect((await run(w, 'restore rabcd', NOW + 30 * 86400000 + 1)).text).toMatch(/^remind: /)
    expect((await run(w, 'restore rabcd', NOW + 30 * 86400000)).text).toContain('restored')
  })
  test('rm on a done reminder works', async () => {
    const w = mk(rem('rabcd', { done: '2026-12-01T09:00:00+00:00' }))
    expect((await run(w, 'rm rabcd')).text).toContain('deleted')
    expect(stored(w)[0]!.deleted).not.toBeNull()
  })
  test('add +0d, today and tomorrow', async () => {
    const w = world()
    await run(w, 'add +0d zero')
    await run(w, 'add today now')
    await run(w, 'add tomorrow later')
    const d = stored(w).map((r) => r.due)
    expect(d[0]).toBe('2026-12-10T10:00:00+00:00')
    expect(d[1]).toBe(d[0])
    expect(d[2]).toBe('2026-12-11T10:00:00+00:00')
  })
  test('snooze accepts +0d-style words but a zero repeat interval stays invalid', async () => {
    const w = world()
    expect((await run(w, 'add +1d x --every 0d')).text).toMatch(/^remind: /)
    expect(file(w)).toBeUndefined()
    expect((await run(w, 'add +1d x --lead 0d')).text).toMatch(/^remind: invalid --lead/)
  })
  test('every error path carries exactly one remind: prefix', async () => {
    const w = mk(rem('rabcd'))
    const cmds = [
      'add nope x', 'add', 'add +1d', 'add +1d x --lead soon', 'add +1d x --bogus', 'add +1d x --every',
      'add +1d x --every 1d --every 2d', 'add +1d x --every 1d --cron "0 9 * * 1"', 'add +1d "x', 'add +1d x --cron nope',
      'done rzzzz', 'done', 'done <x>', 'snooze rabcd', 'snooze rabcd nope', 'snooze rzzzz +3d', 'rm rzzzz',
      'restore rzzzz', 'restore rabcd', 'frobnicate',
    ]
    for (const c of cmds) {
      const { text } = await run(w, c)
      expect(text, c).toMatch(/^remind: /)
      expect(text, c).not.toMatch(/remind: remind:/)
      expect(text.slice(8), c).not.toMatch(/^remind: /)
    }
    const r = await runCommand(port(w), 'add +1d x', { kind: 'tool' }, ctx())
    expect(r.text).toBe('remind: this command is for the user')
  })
})
