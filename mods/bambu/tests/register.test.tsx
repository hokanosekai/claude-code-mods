import { expect, test } from 'claude-code/testing'

import { notReady } from '../hooks/command'
import { boot, onCommand, onEvent, register, runToolHook } from '../hooks/register'
import { env as watchEnv } from '../hooks/watch'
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
const cfg = { host: '', serial: '', accessCode: '', model: '', helperPath: '', nozzle: '', studioDir: '', slicerPath: '' }
const E = (args: string) => ({ command: 'bambu', args, origin: { kind: 'composer' } }) as any

const HELLO = { stream: 'stdout' as const, text: '{"t":"hello","version":"0.2.0","protocol":2}\n' }

// The phases a boot writes, in order. The scripted helper says hello and then dies, so boot ends in failed:
// what matters is the phase reached on hello.
async function phases($: any, run: () => Promise<void>) {
  const seen: string[] = []
  const set = $.state.set
  $.state.set = async (ref: any, value: any, o?: any) => {
    const v = value?.value
    if (v && typeof v === 'object' && 'phase' in v) seen.push(v.phase)
    return set(ref, value, o)
  }
  await run()
  return seen
}

test('no printer: the helper still starts, with no printer variables, and the phase says no_printer', async () => {
  const { $, w } = bare()
  w.files.add('/h/bambu-helper')
  w.children.push([HELLO])
  const seen = await phases($, () => boot($, { ...cfg, helperPath: '/h/bambu-helper', host: '192.0.2.9', studioDir: '/s' }))
  expect(w.opens[0]!.env).toMatchObject({ BAMBU_HOST: '', BAMBU_SERIAL: '', BAMBU_ACCESS_CODE: '', BAMBU_STUDIO_DIR: '/s' })
  expect(seen).toContain('no_printer')
  expect(seen).not.toContain('running')
  expect(notReady({ phase: 'no_printer', detail: null, version: '0.2.0' })).toContain('Presets, 3MF et découpe restent disponibles')
})

test('with a printer the running phase is kept and the printer variables are passed', async () => {
  const { $, w } = bare()
  w.files.add('/h/bambu-helper')
  w.children.push([HELLO])
  const seen = await phases($, () => boot($, { ...cfg, helperPath: '/h/bambu-helper', host: '192.0.2.9', serial: 'SERIAL01', accessCode: 'code1234' }))
  expect(w.opens[0]!.env).toMatchObject({ BAMBU_HOST: '192.0.2.9', BAMBU_SERIAL: 'SERIAL01' })
  expect(seen).toContain('running')
  expect(seen).not.toContain('no_printer')
})

test('/bambu status with no printer answers the not-ready text, whatever the case', async () => {
  const { $ } = bare()
  await boot($, cfg)
  const h = await read($, helperAtom)
  expect(((await onCommand($, E('status'))) as any).text).toBe(notReady(h))
  expect(((await onCommand($, E('  STATUS '))) as any).text).toBe(notReady(h))
  expect(((await onCommand($, E('foo'))) as any).text).toBe('usage : /bambu [status|ams|panel|presets|inspect|restart]')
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

test('a reload keeps notify_claude: the option is read when the module loads, not only at session.start', () => {
  register((() => {}) as any, { notify_claude: false } as any)
  expect(watchEnv.notify).toBe(false)
  register((() => {}) as any, {} as any)
  expect(watchEnv.notify).toBe(true)
})

test('a write command that did not come from the person is refused before anything else', async () => {
  const { $, w } = bare()
  await putPrinter($, printing())
  for (const origin of [{ kind: 'plugin', name: 'other' }, { kind: 'sdk' }, undefined]) {
    for (const sub of ['print /x.3mf', 'pause', 'resume', 'stop', 'temp buse 200', 'ams-slot 0 "x"']) {
      const r = await onCommand($, { command: 'bambu', args: sub, origin } as any)
      expect(r.text).toContain('ne s’exécute que tapée par l’utilisateur')
    }
  }
  expect(w.calls).toEqual([])
  const typed = await onCommand($, { command: 'bambu', args: 'stop', origin: { kind: 'composer' } } as any)
  expect(typed.text).not.toContain('ne s’exécute que')
})
