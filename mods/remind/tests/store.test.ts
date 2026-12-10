import { describe, expect, test } from 'claude-code/testing'

import { type RemindFile, type Reminder, serializeFile } from '../hooks/model'
import { type Ctx, configDir, load, mutate } from '../hooks/store'
import { parseIso } from '../hooks/time'
import { fixedLocal } from './locals'
import { DIR, FILE, file, port, world } from './harness'

const NOW = parseIso('2026-12-09T21:00:00Z') as number
const ctx: Ctx = { now: () => NOW, local: fixedLocal(0) }
const rem = (id: string, o: Partial<Reminder> = {}): Reminder => ({
  id,
  title: id,
  due: '2026-12-10T09:00:00+00:00',
  lead: null,
  repeat: null,
  project: null,
  snoozedUntil: null,
  created: '2026-01-01T09:00:00+00:00',
  createdBy: 'user',
  done: null,
  deleted: null,
  history: [],
  ...o,
})
const text = (...r: Reminder[]) => serializeFile({ version: 1, reminders: r })
const ids = (t: string | undefined) => (JSON.parse(t ?? '{"reminders":[]}') as RemindFile).reminders.map(r => r.id)
const add = (r: Reminder) => (f: RemindFile) => ({ file: { ...f, reminders: [...f.reminders, r] }, out: r.id })
const copies = (w: ReturnType<typeof world>) => [...w.files.keys()].filter(p => p.includes('reminders.json.corrupt-'))

describe('store', () => {
  test('configDir: CLAUDE_CONFIG_DIR, else HOME/.claude', async () => {
    const $ = port(world(), { CLAUDE_CONFIG_DIR: '/x' })
    expect(await configDir($)).toBe('/x')
  })

  test('configDir falls back to HOME', async () => {
    const $ = port(world(), { HOME: '/home/user' })
    expect(await configDir($)).toBe('/home/user/.claude')
  })

  test('missing file: load says missing, mutate creates it', async () => {
    const w = world()
    const $ = port(w)
    expect(await load($, ctx)).toEqual({ kind: 'missing' })
    expect(await mutate($, add(rem('rabcd')), ctx)).toEqual({ out: 'rabcd' })
    expect(ids(file(w))).toEqual(['rabcd'])
    const l = await load($, ctx)
    expect(l.kind).toBe('ok')
  })

  test('a racing writer: first write misses, change retried on top of the other one', async () => {
    const w = world({ 'reminders.json': text(rem('r0000')) })
    const $ = port(w)
    let first = true
    w.beforeWrite = () => {
      if (!first) return
      first = false
      w.files.set(FILE, { text: text(rem('r0000'), rem('rothr')), version: ++w.versions })
    }
    expect(await mutate($, add(rem('rmine')), ctx)).toEqual({ out: 'rmine' })
    expect(ids(file(w))).toEqual(['r0000', 'rothr', 'rmine'])
  })

  test('5 misses: busy error, file unchanged', async () => {
    const w = world({ 'reminders.json': text(rem('r0000')) })
    const $ = port(w)
    w.racing = true
    const before = file(w)
    const r = await mutate($, add(rem('rmine')), ctx)
    expect(r).toEqual({ error: 'busy: reminders.json changed 5 times, try again' })
    expect(file(w)).toBe(before)
  })

  test('corrupt: refused, original untouched, one copy even after two loads', async () => {
    const w = world({ 'reminders.json': '{ nope' })
    const $ = port(w)
    expect(await load($, ctx)).toEqual({ kind: 'corrupt' })
    expect(await load($, ctx)).toEqual({ kind: 'corrupt' })
    expect(await mutate($, add(rem('rmine')), ctx)).toEqual({ error: 'read-only: reminders.json is corrupt; fix or move it' })
    expect(file(w)).toBe('{ nope')
    expect(copies(w)).toEqual([`${DIR}/reminders.json.corrupt-20261209T210000`])
    expect(w.files.get(copies(w)[0]!)?.text).toBe('{ nope')
  })

  test('corrupt: a different content gets its own copy', async () => {
    const w = world({ 'reminders.json': '{ a', 'reminders.json.corrupt-20200101T000000': '{ old' })
    const $ = port(w)
    await load($, ctx)
    expect(copies(w).length).toBe(2)
  })

  test('tooNew: read-only error, file untouched', async () => {
    const t = JSON.stringify({ version: 2, reminders: [] })
    const w = world({ 'reminders.json': t })
    const $ = port(w)
    expect(await load($, ctx)).toEqual({ kind: 'tooNew' })
    expect(await mutate($, add(rem('rmine')), ctx)).toEqual({ error: 'read-only: reminders.json is from a newer remind; update remind' })
    expect(file(w)).toBe(t)
    expect(copies(w)).toEqual([])
  })

  test('fn error: returned as is, nothing written', async () => {
    const t = text(rem('r0000'))
    const w = world({ 'reminders.json': t })
    const $ = port(w)
    expect(await mutate($, () => ({ error: 'nope' }), ctx)).toEqual({ error: 'nope' })
    expect(file(w)).toBe(t)
  })

  test('purge: deleted for more than 30 days goes on write', async () => {
    const w = world({ 'reminders.json': text(rem('rold0', { deleted: '2026-10-01T09:00:00+00:00' }), rem('rnew0', { deleted: '2026-12-01T09:00:00+00:00' })) })
    const $ = port(w)
    expect(await mutate($, f => ({ file: f, out: 1 }), ctx)).toEqual({ out: 1 })
    expect(ids(file(w))).toEqual(['rnew0'])
  })

  test('write denied: error with the reason, no retry', async () => {
    const w = world({ 'reminders.json': text(rem('r0000')) })
    const $ = port(w)
    let n = 0
    w.failWrite = () => (n++, true)
    const r = await mutate($, add(rem('rmine')), ctx)
    expect(r).toHaveProperty('error')
    expect((r as { error: string }).error).toContain('EACCES')
    expect(n).toBe(1)
  })

  test('read denied: error, nothing written', async () => {
    const t = text(rem('r0000'))
    const w = world({ 'reminders.json': t })
    const $ = port(w)
    w.failRead = () => true
    const r = await mutate($, add(rem('rmine')), ctx)
    expect((r as { error: string }).error).toContain('cannot read')
    expect(file(w)).toBe(t)
  })

  test('torn read then good read: ok, no copy', async () => {
    const good = text(rem('r0000'))
    const w = world({ 'reminders.json': good })
    const $ = port(w)
    let n = 0
    // after the first stat the file is part written; after the second it is finished (new version each time)
    w.afterStat = () => {
      const t = n++ === 0 ? '{"version":1,"rem' : n === 2 ? good : undefined
      if (t !== undefined) w.files.set(FILE, { text: t, version: ++w.versions })
    }
    const l = await load($, ctx)
    expect(l.kind).toBe('ok')
    expect(copies(w)).toEqual([])
  })

  test('stable empty file: corrupt, one copy', async () => {
    const w = world({ 'reminders.json': '' })
    const $ = port(w)
    expect(await load($, ctx)).toEqual({ kind: 'corrupt' })
    expect(await load($, ctx)).toEqual({ kind: 'corrupt' })
    expect(copies(w).length).toBe(1)
    expect(file(w)).toBe('')
  })

  test('write between stat and read: the write misses, the retry keeps both changes', async () => {
    const w = world({ 'reminders.json': text(rem('r0000')) })
    const $ = port(w)
    let first = true
    w.afterStat = () => {
      if (!first) return
      first = false
      w.files.set(FILE, { text: text(rem('r0000'), rem('rothr')), version: ++w.versions })
    }
    expect(await mutate($, add(rem('rmine')), ctx)).toEqual({ out: 'rmine' })
    expect(ids(file(w))).toEqual(['r0000', 'rothr', 'rmine'])
  })

  test('load on EIO: error, no throw', async () => {
    const w = world({ 'reminders.json': text(rem('r0000')) })
    const $ = port(w)
    w.failRead = () => true
    const l = await load($, ctx)
    expect(l.kind).toBe('error')
    expect(copies(w)).toEqual([])
  })

  test('copies are capped at 5', async () => {
    const files: Record<string, string> = {}
    for (let i = 1; i <= 5; i++) files[`reminders.json.corrupt-2026010${i}T000000`] = `{ old${i}`
    const w = world({ 'reminders.json': '{ new', ...files })
    const $ = port(w)
    expect(await load($, ctx)).toEqual({ kind: 'corrupt' })
    expect(copies(w).length).toBe(5)
  })
})
