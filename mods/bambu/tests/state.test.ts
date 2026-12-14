import { expect, test } from 'claude-code/testing'

import { read } from 'claude-code'
import { failRunningSlices, putSlice, slices, armTicker, helperAtom, markStale, newGeneration, printer, putPrinter, setHelper, setTick, snapshot } from '../hooks/state'
import { NOW, printing } from './fixtures'
import { memoryState } from './memstate'

// The test's own $ has no state port and no $.ui.status: these tests run the module on a bare port that
// has an in-memory state, a fixed clock, and a status line they can read back.
const bare = () => {
  const seen: { status: string | undefined } = { status: undefined }
  const $: any = {
    state: memoryState(),
    clock: { now: async () => NOW },
    ui: { status: (t: string | undefined) => void (seen.status = t) },
  }
  return { $, seen }
}

test('putPrinter stores by id and sets the status line', async () => {
  const { $, seen } = bare()
  await putPrinter($, printing())
  expect((await printer($))?.serial4).toBe('AB12')
  expect(seen.status).toBe('🖨 62% · 1h14 · c87/140')
})

test('markStale turns online printers stale, leaves the rest', async () => {
  const { $ } = bare()
  await putPrinter($, printing())
  await markStale($)
  expect((await printer($))?.connection).toBe('stale')
  await putPrinter($, printing({ connection: 'offline' }))
  await markStale($)
  expect((await printer($))?.connection).toBe('offline')
})

test('setHelper patches the helper status', async () => {
  const { $ } = bare()
  await setHelper($, { phase: 'running', version: '0.1.0' })
  const h = await read($, helperAtom)
  expect(h.phase).toBe('running')
  expect(h.version).toBe('0.1.0')
  expect('crashes' in h).toBe(false)
})

test('markStale refreshes the status line', async () => {
  const { $, seen } = bare()
  await putPrinter($, printing({ job: { ...printing().job, state: 'IDLE' } }))
  expect(seen.status).toBe('🖨 idle')
  await markStale($)
  expect(seen.status).toBe('🖨 sans nouvelles')
})

test('snapshot reads the three atoms, newGeneration invalidates the older check', async () => {
  const { $ } = bare()
  await putPrinter($, printing())
  await setTick($, NOW)
  const s = await snapshot($)
  expect(s.printers['main']?.serial4).toBe('AB12')
  expect(s.tick).toBe(NOW)
  expect(s.helper.phase).toBe('unconfigured')
  const first = await newGeneration($)
  expect(await first()).toBe(true)
  const second = await newGeneration($)
  expect(await first()).toBe(false)
  expect(await second()).toBe(true)
})

test('two overlapping boots: exactly one is current, even at the same clock time', async () => {
  const { $ } = bare()
  const [a, b] = await Promise.all([newGeneration($), newGeneration($)])
  expect([await a(), await b()].filter(Boolean).length).toBe(1)
  const c = await newGeneration($)
  expect(await a()).toBe(false)
  expect(await b()).toBe(false)
  expect(await c()).toBe(true)
})

test('armTicker cancels the previous interval before arming another', async () => {
  const timers: Array<{ fn: () => void; cancelled: boolean }> = []
  const { $, seen } = bare()
  $.clock.every = (_ms: number, fn: () => void) => {
    const t = { fn, cancelled: false }
    timers.push(t)
    return { cancel: () => void (t.cancelled = true) }
  }
  armTicker($)
  armTicker($)
  expect(timers.map(t => t.cancelled)).toEqual([true, false])
  timers[1]!.fn()
  for (let i = 0; i < 50; i++) await Promise.resolve() // let the tick's async body settle
  expect((await snapshot($)).tick).toBe(NOW)
  expect(seen.status).toBe('🖨 non configuré')
})

test('failRunningSlices turns running jobs into failed and leaves finished ones', async () => {
  const { $ } = bare()
  const job = (id: string, state: 'running' | 'done') => ({ jobId: id, state, percent: 50, message: '', error: null, result: null })
  await putSlice($, job('0000000000000001', 'running'))
  await putSlice($, job('0000000000000002', 'done'))
  await failRunningSlices($)
  const all = await slices($)
  expect(all['0000000000000001']).toMatchObject({ state: 'failed', error: { code: 'helper_gone' } })
  expect(all['0000000000000002']!.state).toBe('done')
})
