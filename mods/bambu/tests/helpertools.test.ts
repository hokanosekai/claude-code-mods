import { describe, expect, test } from 'claude-code/testing'

import { runHelperTool } from '../hooks/tools'
import { runToolHook, stopHelper } from '../hooks/register'
import { rpcDetach } from '../hooks/rpc'
import { helperCommand } from '../hooks/command'
import { HOSTILE, wired } from './wired'

describe('helper tools', () => {
  test('bambu_presets frames names from disk and passes only bounded filters', async () => {
    const { $, asked } = wired(() => ({ result: { items: [{ kind: 'process', name: HOSTILE, origin: 'user', inherits: '', compatible: true }], total: 1, truncated: false } }))
    const r = (await runHelperTool($, 'bambu_presets', { kind: 'process', query: 'x'.repeat(500) })).result
    expect(r).toContain('<untrusted field="name">')
    expect(r).not.toContain('</untrusted>\u202e')
    expect(r.split('</untrusted>').length).toBe(2) // exactly one closing frame: the hostile one was defused
    expect(asked[0]!.params.text.length).toBe(80)
    expect((await runHelperTool($, 'bambu_presets', { kind: 'bogus' })).result).toContain('kind doit valoir')
  })
  test('runToolHook routes the new tools and leaves foreign ones alone', async () => {
    const { $ } = wired(() => ({ result: { items: [], total: 0, truncated: false } }))
    expect(((await runToolHook($, { tool: 'mcp__bambu__bambu_presets', ...{} } as any, () => 'next')) as any).result).toContain('Aucun preset')
    expect(await runToolHook($, { tool: 'Bash' }, () => 'next')).toBe('next')
  })
  test('stopHelper closes the input, then signals, and forgets the child', async () => {
    const { $, w } = wired(() => ({ result: {} }))
    await stopHelper($)
    expect(w.calls).toEqual(['end tok', 'signal tok SIGTERM'])
    await stopHelper($) // nothing left: no second call
    expect(w.calls.length).toBe(2)
    rpcDetach()
  })

  test('bambu_preset_detail frames the key of every entry as well as its value', async () => {
    const { $ } = wired(() => ({ result: { kind: 'process', name: 'A', origin: 'user', chain: ['A'], entries: [{ key: HOSTILE, value: '1', from: 'A' }], truncated: false, allowedOverrides: ['layer_height'] } }))
    const r = (await runHelperTool($, 'bambu_preset_detail', { kind: 'process', name: 'A' })).result
    expect(r).toContain('<untrusted field="key">')
    expect(r).not.toContain('</untrusted>\u202e')
    expect(r.split('</untrusted>').length - 1).toBe(r.split('<untrusted ').length - 1) // every frame closes once: the hostile closer was defused
  })
  test('/bambu presets <kind> <exact name> shows the detail, otherwise the list', async () => {
    const list = { items: [{ kind: 'process', name: 'My Draft', origin: 'user', inherits: 'Base', compatible: true }], total: 1, truncated: false }
    const detail = { kind: 'process', name: 'My Draft', origin: 'user', chain: ['My Draft', 'Base'], entries: [{ key: 'layer_height', value: '0.2', from: 'Base' }], truncated: false, allowedOverrides: ['layer_height'] }
    const { $, asked } = wired(m => ({ result: m === 'presets.list' ? list : detail }))
    const t = await helperCommand($, 'presets', 'process my draft')
    expect(asked.map(a => a.method)).toEqual(['presets.list', 'presets.detail'])
    expect(t).toContain('layer_height = 0.2')
    const w2 = wired(() => ({ result: list }))
    expect(await helperCommand(w2.$, 'presets', 'process draft')).toContain('My Draft')
    expect(w2.asked.map(a => a.method)).toEqual(['presets.list'])
  })
})
