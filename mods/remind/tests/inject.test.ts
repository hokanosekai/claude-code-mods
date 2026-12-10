import { describe, expect, test } from 'claude-code/testing'

import { type Gate, onCompact, onPromptSubmit, shouldInject } from '../hooks/inject'
import { type Reminder, serializeFile } from '../hooks/model'
import { refreshStatus } from '../hooks/status'
import { parseIso } from '../hooks/time'
import { fixedLocal } from './locals'
import { file, port, world } from './harness'

const L = fixedLocal(0)
const D1 = parseIso('2026-12-10T10:00:00Z') as number
const D2 = parseIso('2026-12-11T10:00:00Z') as number
const rem = (id: string, o: Partial<Reminder> = {}): Reminder => ({
  id, title: id, due: '2026-12-10T09:00:00+00:00', lead: null, repeat: null, project: null, snoozedUntil: null,
  created: '2026-01-01T09:00:00+00:00', createdBy: 'user', done: null, deleted: null, history: [], ...o,
})
const text = (...r: Reminder[]) => serializeFile({ version: 1, reminders: r })

// port(w) plus the clock, cwd and status the hooks use.
function mk(files: Record<string, string>, over: Record<string, unknown> = {}) {
  const w = world(files)
  const st = { now: D1, status: 'unset' as string | undefined }
  const $ = port(w)
  $.clock = { now: async () => st.now }
  $.session = { cwd: async () => '/work' }
  $.ui = { status: (t: string | undefined) => void (st.status = t) }
  Object.assign($, over)
  return { w, st, $ }
}
const gate = (): Gate => ({ lastDay: null, forced: false })
const prompt = async ($: any, g: Gate, kind = 'composer', extra: any = {}) => {
  let seen: any
  await onPromptSubmit($, { text: 'hi', origin: { kind }, ...extra }, async (x: any) => ((seen = x), undefined), g, L)
  return seen
}

describe('inject', () => {
  test('shouldInject truth table', () => {
    expect(shouldInject({ lastDay: null, forced: false }, 'composer', 'a')).toBe(true)
    expect(shouldInject({ lastDay: 'a', forced: false }, 'sdk', 'a')).toBe(false)
    expect(shouldInject({ lastDay: 'a', forced: false }, 'bridge', 'b')).toBe(true)
    expect(shouldInject({ lastDay: 'a', forced: true }, 'composer', 'a')).toBe(true)
    expect(shouldInject({ lastDay: null, forced: true }, 'task-notification', 'a')).toBe(false)
  })

  test('first prompt injects, second same day does not, next day does', async () => {
    const { $, st } = mk({ 'reminders.json': text(rem('ra001')) })
    const g = gate()
    expect((await prompt($, g)).context?.[0]).toContain('ra001')
    expect(g.lastDay).toBe('2026-12-10')
    expect((await prompt($, g)).context).toBeUndefined()
    st.now = D2
    expect((await prompt($, g)).context?.[0]).toContain('ra001')
  })

  test('a notification neither injects nor consumes', async () => {
    const { $ } = mk({ 'reminders.json': text(rem('ra001')) })
    const g = gate()
    expect((await prompt($, g, 'task-notification')).context).toBeUndefined()
    expect(g.lastDay).toBeNull()
    expect((await prompt($, g)).context?.[0]).toContain('ra001')
  })

  test('compaction: agentId and precompute ignored, plain forces', async () => {
    const { $ } = mk({ 'reminders.json': text(rem('ra001')) })
    const g = gate()
    await prompt($, g)
    const next = async () => 'r'
    await onCompact($, { agentId: 'a' }, next, g)
    await onCompact($, { trigger: 'precompute' }, next, g)
    expect(g.forced).toBe(false)
    expect(await onCompact($, { trigger: 'manual' }, next, g)).toBe('r')
    expect(g.forced).toBe(true)
    expect((await prompt($, g)).context?.[0]).toContain('ra001')
    expect(g.forced).toBe(false)
  })

  test('a reminder done between days is absent from the next block', async () => {
    const { $, st, w } = mk({ 'reminders.json': text(rem('ra001'), rem('ra002')) })
    const g = gate()
    await prompt($, g)
    w.files.set('/cfg/reminders.json', { text: text(rem('ra001', { done: '2026-12-10T12:00:00+00:00' }), rem('ra002')), version: 99 })
    st.now = D2
    const c = (await prompt($, g)).context[0]
    expect(c).not.toContain('ra001')
    expect(c).toContain('ra002')
  })

  test('nothing active: no context, lastDay updated', async () => {
    const { $ } = mk({ 'reminders.json': text(rem('ra001', { due: '2027-06-01T09:00:00+00:00' })) })
    const g = gate()
    expect((await prompt($, g)).context).toBeUndefined()
    expect(g.lastDay).toBe('2026-12-10')
  })

  test('missing file: nothing, day consumed', async () => {
    const { $ } = mk({})
    const g = gate()
    expect((await prompt($, g)).context).toBeUndefined()
    expect(g.lastDay).toBe('2026-12-10')
  })

  test('corrupt file: error block once per day', async () => {
    const { $, st } = mk({ 'reminders.json': '{nope' })
    const g = gate()
    expect((await prompt($, g)).context?.[0]).toContain('corrupt')
    expect((await prompt($, g)).context).toBeUndefined()
    st.now = D2
    expect((await prompt($, g)).context?.[0]).toContain('corrupt')
  })

  test('existing context is kept', async () => {
    const { $ } = mk({ 'reminders.json': text(rem('ra001')) })
    const c = (await prompt($, gate(), 'composer', { context: ['x'] })).context
    expect(c[0]).toBe('x')
    expect(c).toHaveLength(2)
  })

  test('a failing read: prompt unchanged, day not consumed', async () => {
    const { $, w } = mk({ 'reminders.json': text(rem('ra001')) })
    w.failRead = () => true
    const g = gate()
    const seen = await prompt($, g)
    expect(seen.text).toBe('hi')
    expect(seen.context).toBeUndefined()
    expect(g.lastDay).toBeNull()
  })

  test('a throwing clock: prompt still passes', async () => {
    const { $ } = mk({}, { clock: { now: async () => { throw new Error('x') } } })
    expect((await prompt($, gate())).text).toBe('hi')
  })

  test('status after each prompt', async () => {
    const { $, st } = mk({ 'reminders.json': text(rem('ra001')) })
    await prompt($, gate())
    expect(st.status).toBe('rem 1!')
  })

  test('bridge and sdk origins inject', async () => {
    for (const k of ['bridge', 'sdk']) {
      const { $ } = mk({ 'reminders.json': text(rem('ra001')) })
      expect((await prompt($, gate(), k)).context?.[0]).toContain('ra001')
    }
  })

  test('forced with lastDay null injects', async () => {
    const { $ } = mk({ 'reminders.json': text(rem('ra001')) })
    expect((await prompt($, { lastDay: null, forced: true })).context?.[0]).toContain('ra001')
  })

  test('a slash command line neither injects nor consumes', async () => {
    const { $ } = mk({ 'reminders.json': text(rem('ra001')) })
    const g = gate()
    expect((await prompt($, g, 'composer', { command: { name: 'x' } })).context).toBeUndefined()
    expect(g.lastDay).toBeNull()
  })

  test('two concurrent submits inject once', async () => {
    const { $ } = mk({ 'reminders.json': text(rem('ra001')) })
    const g = gate()
    const [a, b] = await Promise.all([prompt($, g), prompt($, g)])
    expect([a, b].filter(x => x.context).length).toBe(1)
  })

  test('a dropped prompt does not consume the day', async () => {
    const { $ } = mk({ 'reminders.json': text(rem('ra001')) })
    const g: Gate = { lastDay: '2026-12-09', forced: true }
    await onPromptSubmit($, { text: 'hi', origin: { kind: 'composer' } }, async () => ({ drop: 'no' }), g, L)
    expect(g).toEqual({ lastDay: '2026-12-09', forced: true })
  })

  test('next throwing propagates, is called once, status refreshed, day not consumed', async () => {
    const { $, st } = mk({ 'reminders.json': text(rem('ra001')) })
    const g = gate()
    let n = 0
    await expect(onPromptSubmit($, { text: 'hi', origin: { kind: 'composer' } }, async () => (n++, Promise.reject(new Error('boom'))), g, L)).rejects.toThrow('boom')
    expect(n).toBe(1)
    expect(st.status).toBe('rem 1!')
    expect(g.lastDay).toBeNull()
  })

  test('a throwing ui.status is swallowed', async () => {
    const { $ } = mk({ 'reminders.json': text(rem('ra001')) }, { ui: { status: () => { throw new Error('x') } } })
    expect((await prompt($, gate())).text).toBe('hi')
  })

  test('a skipped compaction does not force', async () => {
    const { $ } = mk({})
    const g = gate()
    await onCompact($, { trigger: 'manual' }, async () => ({ skip: 'veto' }), g)
    expect(g.forced).toBe(false)
  })
})

describe('status', () => {
  test('rem 2!', async () => {
    const { $, st } = mk({ 'reminders.json': text(rem('ra003'), rem('ra004', { due: '2026-12-01T09:00:00+00:00' })) })
    await refreshStatus($, L)
    expect(st.status).toBe('rem 2!')
  })
  test('rem 1~', async () => {
    const { $, st } = mk({ 'reminders.json': text(rem('ra003', { due: '2026-12-12T09:00:00+00:00', lead: 'P3D' })) })
    await refreshStatus($, L)
    expect(st.status).toBe('rem 1~')
  })
  test('rem ⚠ on corrupt', async () => {
    const { $, st } = mk({ 'reminders.json': '{nope' })
    await refreshStatus($, L)
    expect(st.status).toBe('rem ⚠')
  })
  test('cleared when nothing, and when missing', async () => {
    const a = mk({ 'reminders.json': text(rem('ra003', { due: '2027-06-01T09:00:00+00:00' })) })
    await refreshStatus(a.$, L)
    expect(a.st.status).toBeUndefined()
    const b = mk({})
    await refreshStatus(b.$, L)
    expect(b.st.status).toBeUndefined()
  })
  test('read error shows rem ⚠', async () => {
    const { $, st, w } = mk({ 'reminders.json': text(rem('ra003')) })
    w.failRead = () => true
    await refreshStatus($, L)
    expect(st.status).toBe('rem ⚠')
  })
})
