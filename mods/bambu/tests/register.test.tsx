import { expect, test } from 'claude-code/testing'

import { notReady } from '../hooks/command'
import { boot, onCommand, onEvent, runToolHook } from '../hooks/register'
import { putPrinter } from '../hooks/state'
import { read } from 'claude-code'
import { helperAtom } from '../hooks/state'
import { NOW, printing } from './fixtures'
import { memoryState } from './memstate'
import { port, portWorld } from './port'

// The entries of the mod, run on a bare port lent an in-memory state, a fixed clock and a recording ui.
// (A test's own `$` has no state port, and its $.command.run reads as a plugin origin.)
function bare(over: { failState?: boolean } = {}) {
  const w = portWorld()
  const seen = { logs: [] as string[], opens: [] as unknown[] }
  const p = port(w)
  const mem = memoryState()
  const $: any = {
    ...p,
    state: over.failState ? { get: async () => { throw new Error('state down') }, set: mem.set } : mem,
    clock: { now: async () => NOW, sleep: async () => {}, every: () => ({ cancel: () => {} }) },
    ui: { status: () => {}, log: (t: string) => void seen.logs.push(t), open: async (a: unknown) => (seen.opens.push(a), { isPlaced: true }) },
  }
  return { $, w, seen }
}
const cfg = { host: '', serial: '', accessCode: '', model: '', helperPath: '' }
const E = (args: string) => ({ command: 'bambu', args, origin: { kind: 'composer' } }) as any

test('unconfigured boot sets the phase and starts nothing', async () => {
  const { $, w } = bare()
  await boot($, cfg)
  expect((await read($, helperAtom)).phase).toBe('unconfigured')
  expect(w.opens.length).toBe(0)
})

test('/bambu status with no printer answers the not-ready text, whatever the case', async () => {
  const { $ } = bare()
  await boot($, cfg)
  const h = await read($, helperAtom)
  expect(((await onCommand($, E('status'))) as any).text).toBe(notReady(h))
  expect(((await onCommand($, E('  STATUS '))) as any).text).toBe(notReady(h))
  expect(((await onCommand($, E('foo'))) as any).text).toBe('usage : /bambu [status|ams|panel|restart]')
})

test('/bambu panel opens the pane', async () => {
  const { $, seen } = bare()
  expect(((await onCommand($, E(''))) as any).text).toBe('Panneau Bambu ouvert.')
  expect(seen.opens).toEqual([{ id: 'bambu', title: 'Bambu' }])
})

test('/bambu with a failing state answers a fixed text', async () => {
  const { $ } = bare({ failState: true })
  expect(((await onCommand($, E('status'))) as any).text).toBe('bambu : erreur interne')
})

test('tool.run on bambu_status returns a framed result', async () => {
  const { $ } = bare()
  await putPrinter($, printing({ job: { ...printing().job, file: 'x<y' } }))
  const r: any = await runToolHook($, { tool: 'mcp__bambu__bambu_status' }, () => 'next')
  expect(r.result).toContain('<untrusted field="file">x‹y</untrusted>')
  expect(await runToolHook($, { tool: 'Bash' }, () => 'next')).toBe('next')
})

test('a helper log line is cleaned and masked before it is logged', async () => {
  const { $, seen } = bare()
  await onEvent($, { t: 'log', level: 'warn', msg: 'connect failed code 12345678\u{202e}\nbad' }, ['12345678'])
  await onEvent($, { t: 'log', level: 'info', msg: 'quiet' }, [])
  expect(seen.logs).toEqual(['bambu-helper: connect failed code *** bad'])
})
