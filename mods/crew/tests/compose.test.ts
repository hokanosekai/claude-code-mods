import { describe, expect, test } from 'claude-code/testing'

import type { Config } from '../hooks/config'
import { directorySection, onCompose, POINTER, SECTION_ID } from '../hooks/compose'
import { cfg, live, ME, NOW, pending, put, putLead, setup } from './crew-world'
import { port } from './harness'

const c = (over: Partial<Config> = {}) => cfg({ scopes: { web: { ...cfg().scopes.web, brief: 'Frontend work\nsecond line' }, infra: { ...cfg().scopes.infra, brief: 'x'.repeat(120) } }, ...over })
const base = { sections: [{ id: 'intro', text: 'hello', scope: 'shared' }] }
const withRoots = (w: any) => {
  w.stats!.set('/work', { kind: 'dir' })
  w.stats!.set('/home/u/.config', { kind: 'dir' })
}
const run = async (w: any, conf: Config | null = c()) => (await onCompose(port(w), {}, async () => base, { cfg: conf, now: NOW })) as any
const OTHER = { pid: 5000, procStart: '', sessionId: 's5', address: 'uds:/run/lead.sock' }

describe('directorySection', () => {
  const lead = { owner: OTHER, since: 0 }
  test('lead view: lead line first, scopes sorted, states, brief first line cut to 80', () => {
    const t = directorySection([live('web', 2000), pending('x-a', { kind: 'ephemeral', brief: 'scratch' })], lead, c(), { scope: null, isLead: true }, null, NOW)
    expect(t.startsWith('You are the crew lead.')).toBe(true)
    const dir = t.split('Crew directory:\n')[1].split('\n')
    expect(dir[0]).toMatch(/^- lead \(live\)/)
    expect(dir.slice(1)).toEqual(['- infra (stopped) - ' + 'x'.repeat(77) + '...', '- web (live) - Frontend work', '- x-a (starting) - ephemeral'])
  })
  test('scope view and both', () => {
    expect(directorySection([], undefined, c(), { scope: 'web', isLead: false }, null, NOW)).toContain('You are crew scope web.\n')
    expect(directorySection([], undefined, c(), { scope: 'web', isLead: true }, null, NOW)).toContain('You are crew scope web and the crew lead.')
    expect(directorySection([], undefined, c(), { scope: 'web', isLead: false }, null, NOW)).toContain('- lead (none)')
  })
  test('stable: no timestamps, same input same text', () => {
    const a = directorySection([live('web', 2000)], undefined, c(), { scope: 'infra', isLead: false }, null, NOW)
    const b = directorySection([live('web', 2000, { startedAt: 5 })], undefined, c(), { scope: 'infra', isLead: false }, null, NOW + 99_999)
    expect(a).toBe(b)
    expect(a).not.toMatch(/\d{4,}/)
  })
  test('extend appends the file, replace substitutes it', () => {
    const w = { scope: 'web', isLead: false }
    const ext = directorySection([], undefined, c({ protocol: { file: '/f', mode: 'extend' } }), w, 'OUR RULES', NOW)
    expect(ext).toContain(POINTER)
    expect(ext).toContain('OUR RULES')
    const rep = directorySection([], undefined, c({ protocol: { file: '/f', mode: 'replace' } }), w, 'OUR RULES', NOW)
    expect(rep).toContain('OUR RULES')
    expect(rep).not.toContain(POINTER)
  })
})

describe('onCompose', () => {
  test('an unregistered session gets nothing', async () => {
    const w = setup()
    putLead(w, OTHER)
    expect(await run(w)).toEqual(base)
  })
  test('no config: untouched', async () => {
    const w = setup()
    putLead(w, ME)
    expect(await run(w, null)).toEqual(base)
  })
  test('the lead gets one session section after the others', async () => {
    const w = setup()
    putLead(w, ME)
    const r = await run(w)
    expect(r.sections).toHaveLength(2)
    expect(r.sections[1]).toMatchObject({ id: SECTION_ID, scope: 'session' })
    expect(r.sections[1].text).toContain('You are the crew lead.')
  })
  test('a scope session is recognised by its entry, not by env', async () => {
    const w = setup({ env: { CREW_SCOPE: 'infra' } })
    expect((await run(w)).sections).toHaveLength(1)
    put(w, live('web', 1000, { owner: ME }))
    expect((await run(w)).sections[1].text).toContain('You are crew scope web.')
  })
  test('a missing protocol file is logged once and the default pointer is used', async () => {
    const w = setup()
    putLead(w, ME)
    const conf = c({ protocol: { file: '/nope/protocol.md', mode: 'extend' } })
    const a = await run(w, conf)
    await run(w, conf)
    expect(a.sections[1].text).toContain(POINTER)
    expect(w.logs.filter((l) => l.includes('/nope/protocol.md'))).toHaveLength(1)
  })
  test('the protocol file is read when present', async () => {
    const w = setup()
    putLead(w, ME)
    withRoots(w)
    w.files.set('/work/p.md', 'OUR RULES\n')
    w.stats!.set('/work/p.md', { kind: 'file' })
    expect((await run(w, c({ protocol: { file: '/work/p.md', mode: 'extend' } }))).sections[1].text).toContain('OUR RULES')
  })
  test('a file that resolves outside roots and ~/.config is refused, one under ~/.config is read', async () => {
    const w = setup()
    putLead(w, ME)
    withRoots(w)
    w.files.set('/etc/secret', 'LEAKED')
    w.stats!.set('/work/link.md', { kind: 'file', realPath: '/etc/secret' })
    const out = await run(w, c({ protocol: { file: '/work/link.md', mode: 'extend' } }))
    expect(out.sections[1].text).not.toContain('LEAKED')
    expect(w.logs.some((l) => l.includes('/work/link.md') && l.includes('outside'))).toBe(true)
    w.files.set('/home/u/.config/p.md', 'CFG RULES')
    w.stats!.set('/home/u/.config/p.md', { kind: 'file' })
    expect((await run(w, c({ protocol: { file: '/home/u/.config/p.md', mode: 'extend' } }))).sections[1].text).toContain('CFG RULES')
  })
  test('a file over 8 KB is not used', async () => {
    const w = setup()
    putLead(w, ME)
    withRoots(w)
    w.files.set('/work/big.md', 'Z'.repeat(9000))
    w.stats!.set('/work/big.md', { kind: 'file' })
    const out = await run(w, c({ protocol: { file: '/work/big.md', mode: 'extend' } }))
    expect(out.sections[1].text).not.toContain('ZZZZ')
    expect(out.sections[1].text).toContain(POINTER)
  })
})

describe('protocol file limits', () => {
  test('a root that is a symlink is compared by its real path', async () => {
    const w = setup()
    putLead(w, ME)
    w.stats!.set('/work', { kind: 'dir', realPath: '/mnt/real' })
    w.stats!.set('/home/u/.config', { kind: 'dir' })
    w.stats!.set('/work/p.md', { kind: 'file', realPath: '/mnt/real/p.md' })
    w.files.set('/mnt/real/p.md', 'REAL RULES')
    expect((await run(w, c({ protocol: { file: '/work/p.md', mode: 'extend' } }))).sections[1].text).toContain('REAL RULES')
  })
  test('the cap is in bytes, not characters', async () => {
    const w = setup()
    putLead(w, ME)
    withRoots(w)
    w.stats!.set('/work/m.md', { kind: 'file' })
    w.files.set('/work/m.md', 'é'.repeat(5000)) // 5000 chars, 10000 bytes
    expect((await run(w, c({ protocol: { file: '/work/m.md', mode: 'extend' } }))).sections[1].text).not.toContain('éé')
  })
  test('a stat without a size is refused', async () => {
    const w = setup()
    putLead(w, ME)
    withRoots(w)
    w.stats!.set('/work/n.md', { kind: 'file' })
    w.files.set('/work/n.md', 'RULES')
    const $: any = port(w)
    const stat = $.fs.stat
    $.fs.stat = async (p: string, o?: any) => {
      const r = await stat(p, o)
      return p === '/work/n.md' ? { ...r, size: undefined } : r
    }
    const r: any = await onCompose($, {}, async () => base, { cfg: c({ protocol: { file: '/work/n.md', mode: 'extend' } }), now: NOW })
    expect(r.sections[1].text).not.toContain('RULES\n')
  })
})
