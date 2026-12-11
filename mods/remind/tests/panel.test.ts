import { describe, expect, test } from 'claude-code/testing'

import { read } from 'claude-code'
import { onCommand, panelAtom, refreshPanel } from '../hooks/panel'
import { type Reminder, parseFile, serializeFile } from '../hooks/model'
import { systemLocal } from '../hooks/time'
import { engine, file, port, start, world } from './harness'

const L = systemLocal
const at = (d: number, h = 12, mi = 0) => new Date(2026, 11, d, h, mi, 0).getTime() // local 2026-12-<d>
const iso = (ms: number) => new Date(ms).toISOString()
const NOW = at(10)
const rem = (id: string, o: Partial<Reminder> = {}): Reminder => ({
  id, title: `title ${id}`, due: iso(at(20)), lead: null, repeat: null, project: null, snoozedUntil: null,
  created: iso(at(1)), createdBy: 'user', done: null, deleted: null, history: [], ...o,
})
const FIXTURE = [
  rem('rlate', { due: iso(at(7)), repeat: { every: '1 month', anchorDay: 7 }, project: '/work/infra' }),
  rem('rsoon', { due: iso(at(15)), lead: 'P7D', note: 'renew at the registrar\nsecond line' }),
  rem('rlatr', { due: iso(at(28)) }),
  rem('rdead', { due: iso(at(12)), deleted: iso(at(9)) }),
]
const mk = (rs: Reminder[] = FIXTURE) => world({ 'reminders.json': serializeFile({ version: 1, reminders: rs }) }, { cwd: '/work/infra' })
const stored = (w: any): Reminder[] => (parseFile(file(w)!) as any).file.reminders
const byId = (w: any, id: string) => stored(w).find(r => r.id === id)

// Wires the engine, the command and tool registration; returns what was registered.
function boot(on: any, w: any, now = NOW, over: { toolFails?: boolean; placed?: boolean } = {}) {
  reg.opens = []
  reg.commands = []
  reg.tools = []
  reg.placed = over.placed !== false
  const clock = engine(on, w, undefined, now)
  on('session.cwd', () => ({ value: w.cwd }))
  on('command.register', (_$: any, e: any) => (reg.commands.push(e), { value: { command: e.name } }))
  on('tool.register', (_$: any, e: any) => {
    if (over.toolFails) throw new Error('tool.register down')
    reg.tools.push(e.name)
    return { value: { tool: e.name } }
  })
  return { reg, clock }
}

const mount = ($: any) =>
  $.ui.mount({
    plugin: 'remind', surface: 'terminal', component: 'Pane', requestId: 'remind',
    props: { title: 'Reminders', isFocused: true, bodyColumns: 100, placement: 'dock' },
  } as any)
const texts = async (ui: any): Promise<string[]> => ((await ui.findAll({ type: 'Text' })) ?? []).map((t: any) => t.text)
const all = async (ui: any) => (await texts(ui)).join('\n')
// The person's /remind, as the command.run hook receives it. A test's own $.command.run always reads as a plugin
// origin (refused, see below), and a test's $ has no env, so the hook's entry runs on a
// bare port over the world, lent the test's state port for the pane atom.
const reg = { commands: [] as any[], tools: [] as string[], opens: [] as any[], placed: true }
const memoryState = () => {
  const m = new Map<string, { value: unknown; version: number }>()
  const k = (ref: any) => `${ref.plugin}/${ref.key}`
  return {
    get: async (ref: any) => m.get(k(ref)) ?? { value: undefined, version: 0 },
    set: async (ref: any, value: unknown, o?: { ifVersion?: number }) => {
      const cur = m.get(k(ref))?.version ?? 0
      if (o?.ifVersion !== undefined && o.ifVersion !== cur) return { isSet: false, version: cur }
      m.set(k(ref), { value, version: cur + 1 })
      return { isSet: true, version: cur + 1 }
    },
  }
}
const typed = async (_$: any, w: any, args = '', state = memoryState()) => {
  const p = port(w)
  const bare = {
    ...p,
    state, // an in-memory pane atom: the test's $ has no state port, this one lets the entry refresh an open panel
    clock: { now: async () => NOW },
    ui: { ...p.ui, status: (t: string | undefined) => void (w.status = t), open: async (a: any) => (reg.opens.push(a), reg.placed ? { isPlaced: true } : { isPlaced: false, reason: 'no surface' }) },
  }
  return (await onCommand(bare, { args, origin: { kind: 'composer' } })) as any
}
// Draws the pane: its first draw loads the file.
const open = async ($: any) => {
  const ui = await mount($)
  await ui.find({ type: 'Text' })
  return ui
}

describe('remind panel', () => {
  test('one card per group with its title and count, deleted collapsed', async ($, on) => {
    const w = mk()
    boot(on, w)
    await start($, w)
    const ui = await open($)
    const t = await all(ui)
    expect(t).toContain('REMIND · 3 active · 0 snoozed')
    expect(t).toContain('■')
    expect(t).toContain('Overdue · 1')
    expect(t).toContain('Due soon · 1')
    expect(t).toContain('Later · 1')
    expect((await ui.findAll({ type: 'Box', key: 'card-Overdue' })).length).toBe(1)
    expect((await ui.findAll({ type: 'Box', key: 'card-Due soon' })).length).toBe(1)
    expect((await ui.findAll({ type: 'Box', key: 'card-Later' })).length).toBe(1)
    expect((await ui.find({ key: 'toggle-deleted' }))?.text).toContain('Recently deleted (1)')
    expect(t).toContain('rlate')
    expect(t).toContain('"title rlate"')
    expect(t).toContain('3d late')
    expect(t).toContain('↻ monthly · infra (missing)')
    expect(t).toContain('lead 7d')
    expect(t).toContain('"title rsoon"')
    expect(t).toContain('"title rlatr"')
    expect(t).not.toContain('title rdead') // collapsed
    expect(t).not.toContain('renew at the registrar') // note folded
    await ui.unmount()
  })

  test('action buttons only on Overdue and Due soon; Later has a fold that reveals them', async ($, on) => {
    const w = mk()
    boot(on, w)
    await start($, w)
    const ui = await open($)
    for (const id of ['rlate', 'rsoon'])
      for (const k of ['done', 'plus1', 'plus7', 'snooze', 'delete', 'note']) expect(await ui.find({ key: `${k}-${id}` })).toBeDefined()
    expect(await ui.find({ key: 'done-rlate' })).toBeDefined()
    expect((await ui.find({ key: 'done-rlate' }))?.text).toContain('done')
    expect(await ui.find({ key: 'expand-rlate' })).toBeUndefined()
    for (const k of ['done', 'plus1', 'plus7', 'snooze', 'delete', 'note']) expect(await ui.find({ key: `${k}-rlatr` })).toBeUndefined()
    expect(await ui.find({ key: 'expand-rlatr' })).toBeDefined()
    await ui.press({ key: 'expand-rlatr' })
    for (const k of ['done', 'plus1', 'plus7', 'snooze', 'delete', 'note']) expect(await ui.find({ key: `${k}-rlatr` })).toBeDefined()
    await ui.press({ key: 'expand-rlatr' })
    expect(await ui.find({ key: 'done-rlatr' })).toBeUndefined()
    await ui.unmount()
  })

  test('footer says when and where', async ($, on) => {
    const w = mk()
    boot(on, w)
    await start($, w)
    const ui = await open($)
    expect(await all(ui)).toContain('✓ updated 12:00 · /cfg/reminders.json')
    await ui.unmount()
  })

  test('an empty file shows the header and the empty state', async ($, on) => {
    const w = mk([])
    boot(on, w)
    await start($, w)
    const ui = await open($)
    const t = await all(ui)
    expect(t).toContain('REMIND · 0 active · 0 snoozed')
    expect(t).toContain('No reminders.')
    expect(t).not.toContain('Overdue')
    await ui.unmount()
  })

  test('recurring row shows its status and last completions; end asks first, then closes the series', async ($, on) => {
    const w = mk([
      rem('rlate', { due: iso(at(7)), repeat: { every: '1 month', anchorDay: 7 }, history: [{ done: iso(at(7, 13)), by: 'claude', result: 'all green' }] }),
      rem('rnone', { due: iso(at(28)), repeat: { every: '1 week' } }),
      rem('rone0', { due: iso(at(28)) }),
    ])
    boot(on, w)
    await start($, w)
    const ui = await open($)
    let t = await all(ui)
    expect(t).toContain('○ not done') // rnone: nothing since the last occurrence
    expect(t).toContain('done 7 Dec by claude: "all green"') // listed without opening the note
    expect(await ui.find({ key: 'end-rone0' })).toBeUndefined() // one-off: no end button
    await ui.press({ key: 'end-rlate' })
    expect(byId(w, 'rlate')!.done).toBeNull() // the first press only asks
    expect(await all(ui)).toContain('End rlate for good?')
    await ui.press({ key: 'cancel-rlate' })
    expect(byId(w, 'rlate')!.done).toBeNull()
    await ui.press({ key: 'end-rlate' })
    await ui.press({ key: 'confirm-rlate' })
    const r = byId(w, 'rlate')!
    expect(r.done).not.toBeNull()
    expect(r.history).toHaveLength(2)
    expect(r.history[1]!.by).toBe('user')
    t = await all(ui)
    expect(t).not.toContain('title rlate')
    await ui.unmount()
  })

  test('done marks the reminder done in the file and the row leaves', async ($, on) => {
    const w = mk()
    boot(on, w)
    await start($, w)
    const ui = await open($)
    await ui.press({ key: 'expand-rlatr' })
    await ui.press({ key: 'done-rlatr' })
    expect(byId(w, 'rlatr')!.done).not.toBeNull()
    expect(byId(w, 'rlatr')!.history).toEqual([])
    expect(await all(ui)).not.toContain('title rlatr')
    expect(await ui.find({ key: 'done-rlatr' })).toBeUndefined()
    await ui.unmount()
  })

  test('done on a recurring one advances it and records history by user', async ($, on) => {
    const w = mk()
    boot(on, w)
    await start($, w)
    const ui = await open($)
    await ui.press({ key: 'done-rlate' })
    const r = byId(w, 'rlate')!
    expect(r.done).toBeNull()
    expect(r.history).toHaveLength(1)
    expect(r.history[0]!.by).toBe('user')
    expect(new Date(r.due).getTime()).toBeGreaterThan(NOW)
    expect(await all(ui)).not.toContain('3d late')
    await ui.unmount()
  })

  test('+7d and +1d set snoozedUntil', async ($, on) => {
    const w = mk()
    boot(on, w)
    await start($, w)
    const ui = await open($)
    await ui.press({ key: 'expand-rlatr' })
    await ui.press({ key: 'plus7-rlatr' })
    expect(new Date(byId(w, 'rlatr')!.snoozedUntil!).getTime()).toBe(at(17, 12))
    await ui.press({ key: 'plus1-rsoon' })
    expect(new Date(byId(w, 'rsoon')!.snoozedUntil!).getTime()).toBe(at(11, 12))
    expect(await all(ui)).toContain('snoozed')
    await ui.unmount()
  })

  test('snooze... asks for a date and parses it; a bad answer shows an error line', async ($, on) => {
    const w = mk()
    boot(on, w)
    await start($, w)
    const ui = await open($)
    await ui.press({ key: 'expand-rlatr' })
    w.answers.push('2026-12-24')
    await ui.press({ key: 'snooze-rlatr' })
    expect(w.asks).toHaveLength(1)
    expect(byId(w, 'rlatr')!.snoozedUntil).toMatch(/^2026-12-24/)
    w.answers.push('someday')
    await ui.press({ key: 'snooze-rsoon' })
    expect(byId(w, 'rsoon')!.snoozedUntil).toBeNull()
    expect(await all(ui)).toContain('invalid date')
    w.answers.push('reject')
    await ui.press({ key: 'snooze-rsoon' }) // no one to ask: nothing thrown, nothing written
    expect(byId(w, 'rsoon')!.snoozedUntil).toBeNull()
    await ui.unmount()
  })

  test('delete asks inline, cancel keeps it, confirm moves it to Recently deleted; restore brings it back', async ($, on) => {
    const w = mk()
    boot(on, w)
    await start($, w)
    const ui = await open($)
    await ui.press({ key: 'expand-rlatr' })
    await ui.press({ key: 'delete-rlatr' })
    expect(byId(w, 'rlatr')!.deleted).toBeNull() // first press only asks
    expect(await ui.find({ key: 'confirm-rlatr' })).toBeDefined()
    expect(await ui.find({ key: 'cancel-rlatr' })).toBeDefined()
    expect(await ui.find({ key: 'done-rlatr' })).toBeUndefined()
    await ui.press({ key: 'cancel-rlatr' })
    expect(await ui.find({ key: 'delete-rlatr' })).toBeDefined()
    await ui.press({ key: 'delete-rlatr' })
    await ui.press({ key: 'confirm-rlatr' })
    expect(byId(w, 'rlatr')!.deleted).not.toBeNull()
    let t = await all(ui)
    expect(t).not.toContain('title rlatr')
    expect((await ui.find({ key: 'toggle-deleted' }))?.text).toContain('Recently deleted (2)')
    await ui.press({ key: 'toggle-deleted' })
    t = await all(ui)
    expect(t).toContain('title rlatr')
    expect(t).toContain('title rdead')
    await ui.press({ key: 'restore-rlatr' })
    expect(byId(w, 'rlatr')!.deleted).toBeNull()
    expect((await ui.find({ key: 'toggle-deleted' }))?.text).toContain('Recently deleted (1)')
    expect(await ui.find({ key: 'done-rlatr' })).toBeDefined()
    await ui.unmount()
  })

  test('only done reminders: the pane says there are none', async ($, on) => {
    const w = mk([rem('rdone', { done: iso(at(9)) })])
    boot(on, w)
    await start($, w)
    const ui = await open($)
    const t = await all(ui)
    expect(t).toContain('No reminders.')
    expect(t).not.toContain('title rdone')
    await ui.unmount()
  })

  test('note toggles the expanded row', async ($, on) => {
    const w = mk()
    boot(on, w)
    await start($, w)
    const ui = await open($)
    await ui.press({ key: 'note-rsoon' })
    let t = await all(ui)
    expect(t).toContain('renew at the registrar')
    expect(t).toContain('second line')
    await ui.press({ key: 'note-rsoon' })
    t = await all(ui)
    expect(t).not.toContain('renew at the registrar')
    await ui.unmount()
  })

  test('a failing write shows an error line and throws nothing', async ($, on) => {
    const w = mk()
    boot(on, w)
    await start($, w)
    const ui = await open($)
    w.failWrite = () => true
    await ui.press({ key: 'expand-rlatr' })
    await ui.press({ key: 'done-rlatr' })
    expect(await all(ui)).toMatch(/cannot write/)
    expect(await all(ui)).not.toContain('✓ updated') // the error replaces the footer
    expect(byId(w, 'rlatr')!.done).toBeNull()
    await ui.unmount()
  })

  test('status updates after an action', async ($, on) => {
    const w = mk()
    boot(on, w)
    await start($, w)
    expect(w.status).toBe('rem 1!') // rlate overdue, rsoon upcoming
    const ui = await open($)
    await ui.press({ key: 'done-rlate' })
    expect(w.status).toBe('rem 1~')
    await ui.press({ key: 'plus7-rsoon' })
    expect(w.status).toBeUndefined()
    await ui.unmount()
  })

  test('a clock tick across local midnight updates the status', async ($, on) => {
    const w = mk([rem('rtomo', { due: iso(at(11)) })])
    const { clock } = boot(on, w, at(10, 23, 30))
    await start($, w)
    expect(w.status).toBeUndefined()
    await clock.advance(20 * 60_000)
    expect(w.status).toBeUndefined()
    await clock.advance(11 * 60_000) // 23:30 + 31 min
    expect(w.status).toBe('rem 1!')
  })

  test('session.start registers the command and the six tools', async ($, on) => {
    const w = mk()
    const { reg } = boot(on, w)
    await start($, w)
    expect(reg.commands.map(c => c.name)).toEqual(['remind'])
    expect(reg.tools).toHaveLength(6)
    expect(w.status).toBe('rem 1!')
  })

  test('session.start survives a failing tool registration', async ($, on) => {
    const w = mk()
    const { reg } = boot(on, w, NOW, { toolFails: true })
    await start($, w)
    expect(reg.commands.map(c => c.name)).toEqual(['remind'])
    expect(w.status).toBe('rem 1!')
  })

  test('command.run from a non-user origin is refused, through the hook', async ($, on) => {
    const w = mk()
    const { reg } = boot(on, w)
    await start($, w)
    const r: any = await $.command.run({ command: 'remind', args: 'done rlatr' } as any)
    expect(r.text).toBe('this command is for the user') // the host adds the single "remind: "
    expect(byId(w, 'rlatr')!.done).toBeNull()
    const r2: any = await $.command.run({ command: 'remind' } as any)
    expect(r2.text).toBe('this command is for the user')
    expect(reg.opens).toHaveLength(0)
  })

  test('the host-facing text has no prefix (the host adds the single one), errors included', async ($, on) => {
    const w = mk()
    boot(on, w)
    await start($, w)
    for (const a of ['add +1d', 'add nope x', 'done rzzzz', 'frobnicate', 'add +1d x --bogus']) {
      const r: any = await typed($, w, a)
      expect(r.text, a).not.toMatch(/^remind:/)
    }
    expect(((await typed($, w, 'add +0d x')) as any).text).toMatch(/^added /)
  })

  test('bare /remind from the user opens the pane', async ($, on) => {
    const w = mk()
    const { reg } = boot(on, w)
    await start($, w)
    const r: any = await typed($, w)
    expect(reg.opens).toHaveLength(1)
    expect(reg.opens[0].id).toBe('remind')
    expect(r.text).toBe('Reminders panel opened.')
  })

  test('a pane that is not placed falls back to the list text', async ($, on) => {
    const w = mk()
    boot(on, w, NOW, { placed: false })
    await start($, w)
    const r: any = await typed($, w)
    expect(r.text).toContain('Overdue (1)')
    expect(r.text).toContain('rlate')
  })

  test('/remind list does not open the pane', async ($, on) => {
    const w = mk()
    const { reg } = boot(on, w)
    await start($, w)
    const r: any = await typed($, w, 'list')
    expect(reg.opens).toHaveLength(0)
    expect(r.text).toContain('rlate')
  })

  test('a tool write by Claude refreshes the status and an opened panel', async ($, on) => {
    const w = mk()
    boot(on, w)
    await start($, w)
    const ui = await open($)
    expect(w.status).toBe('rem 1!')
    const r: any = await $.tool.call({ tool: 'mcp__remind__remind_add', title: 'fresh one', due: '2026-12-10' } as any)
    expect(JSON.stringify(r)).toContain('added')
    expect(w.status).toBe('rem 2!')
    expect(await all(ui)).toContain('fresh one')
    await ui.unmount()
  })

  test('a guarded tool call asks through the real AskUserQuestion path: Yes runs, No is denied', async ($, on) => {
    const w = mk()
    boot(on, w)
    await start($, w)
    w.answers.push('No')
    const no: any = await $.tool.call({ tool: 'mcp__remind__remind_done', id: 'rlatr' } as any)
    expect(JSON.stringify(no)).toContain("user declined")
    expect(byId(w, 'rlatr')!.done).toBeNull()
    w.answers.push('Yes')
    const yes: any = await $.tool.call({ tool: 'mcp__remind__remind_done', id: 'rlatr' } as any)
    expect(JSON.stringify(yes)).toContain('done rlatr')
    expect(byId(w, 'rlatr')!.done).not.toBeNull()
    expect(w.asks).toHaveLength(2)
  })

  test('/remind add, rm and restore refresh an open panel (the atom follows each write)', async ($, on) => {
    const w = mk()
    boot(on, w)
    await start($, w)
    const state = memoryState()
    const titles = async () => {
      const b: any = { ...port(w), state, clock: { now: async () => NOW } }
      return (await read(b, panelAtom)).reminders.filter(r => !r.deleted).map(r => r.title)
    }
    // Opening: the panel was loaded once (what the first draw does), now it is "open".
    await refreshPanel({ ...port(w), state, clock: { now: async () => NOW } } as any)
    expect(await titles()).not.toContain('fresh one')
    const r: any = await typed($, w, 'add +3d "fresh one"', state)
    expect(r.text).toContain('added')
    expect(await titles()).toContain('fresh one')
    const id = /added (\w+)/.exec(r.text)![1]!
    await typed($, w, `rm ${id}`, state)
    expect(await titles()).not.toContain('fresh one')
    await typed($, w, 'rm rlatr', state)
    expect(await titles()).not.toContain('title rlatr')
    await typed($, w, 'restore rlatr', state)
    expect(await titles()).toContain('title rlatr')
  })

  test('a command on a panel never opened leaves the atom alone', async ($, on) => {
    const w = mk()
    boot(on, w)
    await start($, w)
    const state = memoryState()
    await typed($, w, 'add +3d "fresh one"', state)
    const b: any = { ...port(w), state }
    expect((await read(b, panelAtom)).loaded).toBe(false)
  })
})
