import { describe, expect, test } from 'claude-code/testing'

import { dropLeadIfMine, leadOf, takeLead } from '../hooks/lead'
import { KEY, type Lead, type Owner } from '../hooks/registry'
import { port, world } from './harness'

const mine: Owner = { pid: 1000, procStart: 'file:111', sessionId: 's1', address: 'uds:/run/1000.sock' }
const them: Owner = { pid: 500, procStart: 'file:222', sessionId: 'o', address: 'uds:/run/500.sock' }
const SF = (pid: number) => `/home/u/.claude/sessions/${pid}.json`

const setup = (lead?: Lead, alive: number[] = [500, 1000]) => {
  const w = world({
    env: { HOME: '/home/u' },
    files: new Map([[SF(500), JSON.stringify({ procStart: '222' })], [SF(1000), JSON.stringify({ procStart: '111' })]]),
  })
  w.answers.set('ps', (argv) => {
    const asked = argv[argv.length - 1].split(',').map(Number)
    const present = asked.filter((p) => alive.includes(p))
    return { code: present.length === asked.length ? 0 : 1, stdout: present.join('\n') + '\n', stderr: '' }
  })
  if (lead) w.store.set(KEY.lead, { value: lead, version: ++w.versions })
  return w
}
const lead = (w: any) => w.store.get(KEY.lead)?.value as Lead | undefined

describe('lead', () => {
  test('takeLead without force over a dead holder takes it', async () => {
    const w = setup({ owner: them, since: 1 }, [1000])
    expect(await takeLead(port(w), mine, false, 10)).toEqual({ ok: true })
    expect(lead(w)).toEqual({ owner: mine, since: 10 })
  })
  test('takeLead without force over a live holder is refused', async () => {
    const w = setup({ owner: them, since: 1 })
    expect(await takeLead(port(w), mine, false, 10)).toEqual({ ok: false, holder: them })
    expect(lead(w)?.owner).toEqual(them)
  })
  test('takeLead when free, and when already mine (refreshes the ids)', async () => {
    const w = setup()
    expect(await takeLead(port(w), mine, false, 10)).toEqual({ ok: true })
    const fresh = { ...mine, sessionId: 'new', address: 'uds:/x' }
    expect(await takeLead(port(w), fresh, false, 20)).toEqual({ ok: true })
    expect(lead(w)).toEqual({ owner: fresh, since: 10 })
  })
  test('takeLead force with a live holder returns it and tells it', async () => {
    const w = setup({ owner: them, since: 1 })
    expect(await takeLead(port(w), mine, true, 10)).toEqual({ ok: true, previous: them })
    expect(lead(w)?.owner).toEqual(mine)
    expect(w.sent.length).toBe(1)
    expect(w.sent[0].to).toBe('uds:/run/500.sock')
    expect(w.sent[0].text).toBe('[crew] lead role taken by another session (hand-started). You are no longer the lead.')
  })
  test('takeLead force still succeeds when the send throws', async () => {
    const w = setup({ owner: them, since: 1 })
    const $ = port(w)
    $.session.send = async () => {
      throw new Error('boom')
    }
    expect(await takeLead($, mine, true, 10)).toEqual({ ok: true, previous: them })
    expect(lead(w)?.owner).toEqual(mine)
    expect(w.logs.length).toBe(1)
  })
  test('takeLead force names my scope when I run one', async () => {
    const w = setup({ owner: them, since: 1 })
    w.store.set(KEY.entry('infra'), { value: { scope: 'infra', state: 'live', owner: mine }, version: ++w.versions })
    await takeLead(port(w), mine, true, 10)
    expect(w.sent[0].text).toContain('(infra)')
  })
  test('takeLead force with a holder without address sends nothing', async () => {
    const w = setup({ owner: { ...them, address: '' }, since: 1 })
    expect(await takeLead(port(w), mine, true, 10)).toEqual({ ok: true, previous: { ...them, address: '' } })
    expect(w.sent).toEqual([])
  })
  test('a holder that changes between check and write is re-decided once', async () => {
    const third: Owner = { pid: 700, procStart: 'file:3', sessionId: 't', address: '' }
    const w = setup({ owner: third, since: 2 })
    const $ = port(w)
    const get = $.store.get
    let stale = true
    // the first read of the lead key is stale: it still shows the live holder that has since been replaced
    $.store.get = async (k: string, o?: any) => (k === KEY.lead && !o && stale ? ((stale = false), { owner: them, since: 1 }) : get(k, o))
    const r = await takeLead($, mine, false, 10)
    expect(r).toEqual({ ok: true })
    expect(lead(w)?.owner).toEqual(mine)
  })
  test('leadOf with a dead holder answers nothing and deletes the key', async () => {
    const w = setup({ owner: them, since: 1 }, [1000])
    expect(await leadOf(port(w), 10)).toBeUndefined()
    expect(w.store.has(KEY.lead)).toBe(false)
  })
  test('leadOf with a live holder answers it', async () => {
    const w = setup({ owner: them, since: 1 })
    expect(await leadOf(port(w), 10)).toEqual({ owner: them, since: 1 })
  })
  test('dropLeadIfMine keeps a lead that is not mine', async () => {
    const w = setup({ owner: them, since: 1 })
    await dropLeadIfMine(port(w), mine)
    expect(lead(w)?.owner).toEqual(them)
    await dropLeadIfMine(port(w), them)
    expect(lead(w)).toBeUndefined()
  })
})
