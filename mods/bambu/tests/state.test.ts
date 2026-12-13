import { expect, test } from 'claude-code/testing'

import { read } from 'claude-code'
import { helperAtom, markStale, printer, putPrinter, setHelper } from '../hooks/state'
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
  expect(h.crashes).toEqual([])
})

test('markStale refreshes the status line', async () => {
  const { $, seen } = bare()
  await putPrinter($, printing({ job: { ...printing().job, state: 'IDLE' } }))
  expect(seen.status).toBe('🖨 idle')
  await markStale($)
  expect(seen.status).toBe('🖨 sans nouvelles')
})
