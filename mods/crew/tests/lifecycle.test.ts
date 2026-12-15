import { describe, expect, test } from 'claude-code/testing'

import { DEFAULTS, type Config } from '../hooks/config'
import { onSessionEnd, onSessionStart, resetStarted } from '../hooks/lifecycle'
import { KEY, type Entry, type Lead, type Owner } from '../hooks/registry'
import { port, world } from './harness'

const NONCE = 'a'.repeat(32)
const SF = (pid: number) => `/home/u/.claude/sessions/${pid}.json`
const them: Owner = { pid: 500, procStart: 'file:222', sessionId: 'o', address: 'uds:/run/500.sock' }
const cfg = (autoLead: boolean): Config => ({ ...DEFAULTS, roots: ['/home/u'], autoLead, scopes: {} })
const pending = (over: Partial<Entry> = {}): Entry => ({
  scope: 'infra', kind: 'durable', state: 'pending', spawnedBy: 'user', cwd: '/w', group: 'g', backend: 'kitty', brief: 'B', trustWait: true, pendingSince: 1, nonce: NONCE, ...over,
})

const setup = (o: { scope?: string; entry?: Entry; lead?: Lead } = {}) => {
  const w = world({
    env: { HOME: '/home/u', ...(o.scope ? { CREW_SCOPE: o.scope, CREW_NONCE: NONCE } : {}) },
    cwd: '/w',
    stats: new Map([['/w', { kind: 'dir' as const }]]),
    files: new Map([
      [SF(500), JSON.stringify({ procStart: '222' })],
      [SF(1000), JSON.stringify({ procStart: '111', messagingSocketPath: '/run/1000.sock' })],
    ]),
  })
  w.answers.set('ps', (argv) => {
    const asked = argv[argv.length - 1].split(',').map(Number)
    return { code: asked.every((p) => [500, 1000].includes(p)) ? 0 : 1, stdout: asked.filter((p) => [500, 1000].includes(p)).join('\n') + '\n', stderr: '' }
  })
  if (o.entry) w.store.set(KEY.entry(o.entry.scope), { value: o.entry, version: ++w.versions })
  if (o.lead) w.store.set(KEY.lead, { value: o.lead, version: ++w.versions })
  return w
}
const entry = (w: any) => w.store.get(KEY.entry('infra'))?.value as Entry | undefined
const lead = (w: any) => w.store.get(KEY.lead)?.value as Lead | undefined
const start = (w: any, c: Config | null = cfg(true), interactive = true) => onSessionStart(port(w), { isInteractive: interactive }, c, 10)
const mineNow: Owner = { pid: 1000, procStart: 'file:111', sessionId: 's1', address: 'uds:/run/1000.sock' }

describe('onSessionStart', () => {
  test('claims the pending entry and submits the brief once', async () => {
    const w = setup({ scope: 'infra', entry: pending() })
    await start(w, cfg(false))
    expect(entry(w)).toMatchObject({ state: 'live', owner: mineNow, brief: '', trustWait: false, startedAt: 10 })
    expect(w.submitted.map((t: string) => t.split('\n\n')[0])).toEqual(['B'])
  })
  test('the first prompt is the brief, then the peers block; no config means the brief alone', async () => {
    const w = setup({ scope: 'infra', entry: pending() })
    await start(w, cfg(false))
    expect(w.submitted[0].startsWith('B\n\nCrew: you are scope infra.\nPeers (SendMessage by name):\n- lead (none)')).toBe(true)
    expect(w.submitted[0].endsWith('Protocol: load /crew:crew-protocol. Call crew_list for the current state.')).toBe(true)
    const w2 = setup({ scope: 'infra', entry: pending() })
    await start(w2, null)
    expect(w2.submitted).toEqual(['B'])
  })
  test('a registry read that throws still submits the plain brief once', async () => {
    const w = setup({ scope: 'infra', entry: pending() })
    const $: any = port(w)
    const keys = $.store.keys
    let calls = 0
    $.store.keys = async () => {
      // the claim reads keys through cas (get/set); the peers read is the first keys() after the claim
      calls++
      if (calls >= 1) throw new Error('keys down')
      return keys()
    }
    await onSessionStart($, { isInteractive: true }, cfg(false), 10)
    expect(w.submitted).toEqual(['B'])
  })
  test('a log that throws in that path does not lose the brief', async () => {
    const w = setup({ scope: 'infra', entry: pending() })
    const $: any = port(w)
    $.store.keys = async () => {
      throw new Error('keys down')
    }
    $.ui.log = async () => {
      throw new Error('log down')
    }
    await onSessionStart($, { isInteractive: true }, cfg(false), 10)
    expect(w.submitted).toEqual(['B'])
  })
  test('the peers block lists only the scopes that accept this one', async () => {
    const w = setup({ scope: 'infra', entry: pending() })
    const c = cfg(false)
    const sc = (name: string, acceptFrom: string[]) => ({ name, cwd: `/home/u/${name}`, brief: `B-${name}`, group: name, args: [], env: {}, acceptFrom, wake: 'ask' as const, autostart: false })
    c.scopes = { infra: sc('infra', ['lead']), notes: sc('notes', ['infra']), secret: sc('secret', ['lead']) }
    await start(w, c)
    const t = w.submitted[0]
    expect(t).toContain('- notes (stopped) - B-notes')
    expect(t).not.toContain('- infra (')
    expect(t).not.toContain('- secret (')
    expect(t).toContain('- lead (none)')
  })
  test('the nonce is cleared at claim', async () => {
    const w = setup({ scope: 'infra', entry: pending() })
    await start(w, cfg(false))
    expect(entry(w)?.nonce).toBeUndefined()
  })
  test('a wrong or missing nonce is not claimed: logged, hand-started', async () => {
    for (const nonce of ['b'.repeat(32), undefined]) {
      const w = setup({ scope: 'infra', entry: pending(nonce === undefined ? { nonce: undefined } : {}) })
      if (nonce) w.env.CREW_NONCE = nonce
      await start(w, cfg(false))
      expect(entry(w)?.state).toBe('pending')
      expect(w.submitted).toEqual([])
      expect(w.logs.length).toBe(1)
    }
  })
  test('a matching nonce in another cwd is not claimed', async () => {
    const w = setup({ scope: 'infra', entry: pending() })
    w.cwd = '/elsewhere'
    w.stats!.set('/elsewhere', { kind: 'dir' })
    await start(w, cfg(false))
    expect(entry(w)?.state).toBe('pending')
    expect(w.submitted).toEqual([])
  })
  test('a cwd that resolves through a symlink to the entry cwd is claimed', async () => {
    const w = setup({ scope: 'infra', entry: pending() })
    w.cwd = '/link'
    w.stats!.set('/link', { kind: 'dir', realPath: '/w' })
    await start(w, cfg(false))
    expect(entry(w)?.state).toBe('live')
  })
  test('an empty brief submits nothing', async () => {
    const w = setup({ scope: 'infra', entry: pending({ brief: '' }) })
    await start(w, cfg(false))
    expect(entry(w)?.state).toBe('live')
    expect(w.submitted).toEqual([])
  })
  test('a non-interactive CREW_SCOPE session leaves everything unchanged', async () => {
    const w = setup({ scope: 'infra', entry: pending() })
    await start(w, cfg(true), false)
    expect(entry(w)).toEqual(pending())
    expect(lead(w)).toBeUndefined()
    expect(w.submitted).toEqual([])
  })
  test('no entry (inherited env): logged, hand-started, takes the lead', async () => {
    const w = setup({ scope: 'infra' })
    await start(w)
    expect(w.logs.length).toBe(1)
    expect(entry(w)).toBeUndefined()
    expect(lead(w)?.owner).toEqual(mineNow)
  })
  test('entry owned by another live process: logged, unchanged', async () => {
    const e = pending({ state: 'live', owner: them, brief: '' })
    const w = setup({ scope: 'infra', entry: e })
    await start(w, cfg(false))
    expect(w.logs.length).toBe(1)
    expect(entry(w)).toEqual(e)
    expect(w.submitted).toEqual([])
  })
  test('a second start of the same process submits once', async () => {
    const w = setup({ scope: 'infra', entry: pending() })
    await start(w, cfg(false))
    await start(w, cfg(false))
    expect(w.submitted.map((t: string) => t.split('\n\n')[0])).toEqual(['B'])
    expect(w.logs).toEqual([])
  })
  test('hand-started, autoLead, lead free: takes it', async () => {
    const w = setup()
    await start(w)
    expect(lead(w)?.owner).toEqual(mineNow)
  })
  test('hand-started, lead held by a live other: unchanged', async () => {
    const l: Lead = { owner: them, since: 1 }
    const w = setup({ lead: l })
    await start(w)
    expect(lead(w)).toEqual(l)
  })
  test('autoLead false: no lead', async () => {
    const w = setup()
    await start(w, cfg(false))
    expect(lead(w)).toBeUndefined()
    await start(w, null)
    expect(lead(w)).toBeUndefined()
  })
})

describe('guards', () => {
  test('a submit that throws restores the brief and logs', async () => {
    const w = setup({ scope: 'infra', entry: pending() })
    const $ = port(w)
    $.prompt.submit = async () => {
      throw new Error('no prompt')
    }
    await onSessionStart($, { isInteractive: true }, cfg(false), 10)
    expect(entry(w)).toMatchObject({ state: 'live', brief: 'B' })
    expect(w.logs.length).toBe(1)
  })
})

describe('onSessionEnd', () => {
  const live = (): Entry => pending({ state: 'live', owner: mineNow, brief: '', trustWait: false })
  const lead0: Lead = { owner: mineNow, since: 1 }
  const end = (w: any, reason: string) => onSessionEnd(port(w), { reason }, 10)

  test('end after start runs no process', async () => {
    resetStarted()
    const w = setup({ entry: live(), lead: lead0 })
    await onSessionStart(port(w), { isInteractive: true }, cfg(false), 10)
    const before = w.execs.length
    await end(w, 'other')
    expect(w.execs.length).toBe(before)
    expect(entry(w)).toBeUndefined()
  })
  test('end without a start and without a session file: no ps, nothing deleted, logged', async () => {
    resetStarted()
    const w = setup({ entry: live(), lead: lead0 })
    w.files.delete(SF(1000))
    await end(w, 'other')
    expect(w.execs).toEqual([])
    expect(entry(w)).toEqual(live())
    expect(lead(w)).toEqual(lead0)
    expect(w.logs.length).toBe(1)
  })
  test('a slow store: lead dropped first, scan cut short and logged', async () => {
    resetStarted()
    const w = setup({ entry: live(), lead: lead0 })
    await onSessionStart(port(w), { isInteractive: true }, cfg(false), 10)
    const $ = port(w)
    const get = $.store.get
    $.store.get = async (k: string, o?: any) => ((w.now += 1500), get(k, o))
    await onSessionEnd($, { reason: 'other' }, 10)
    expect(lead(w)).toBeUndefined()
    expect(entry(w)).toBeDefined()
    expect(w.logs).toContain('crew: end cleanup cut short')
  })
  test("'clear' leaves the registry untouched", async () => {
    const w = setup({ entry: live(), lead: lead0 })
    await end(w, 'clear')
    expect(entry(w)).toEqual(live())
    expect(lead(w)).toEqual(lead0)
  })
  test("'unload' leaves the registry untouched", async () => {
    const w = setup({ entry: live(), lead: lead0 })
    await end(w, 'unload')
    expect(entry(w)).toEqual(live())
    expect(lead(w)).toEqual(lead0)
  })
  test('an exit deletes my entry and frees my lead', async () => {
    const w = setup({ entry: live(), lead: lead0 })
    await end(w, 'prompt_input_exit')
    expect(entry(w)).toBeUndefined()
    expect(lead(w)).toBeUndefined()
  })
  test('one cas attempt, no sleep, when the store races', async () => {
    const w = setup({ entry: live(), lead: lead0 })
    w.racing = 100
    await end(w, 'prompt_input_exit')
    expect(w.now).toBe(0)
    expect(entry(w)).toBeDefined()
    expect(lead(w)).toEqual(lead0)
  })
  test('the old lead after a forced take does not drop the new one', async () => {
    const l: Lead = { owner: them, since: 5 }
    const w = setup({ entry: live(), lead: l })
    await end(w, 'other')
    expect(lead(w)).toEqual(l)
    expect(entry(w)).toBeUndefined()
  })
})
