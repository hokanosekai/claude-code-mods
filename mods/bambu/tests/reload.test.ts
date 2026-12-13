import { expect, test } from 'claude-code/testing'

import { boot, onCommand, stopHelper } from '../hooks/register'
import { attach, liveToken } from '../hooks/link'
import { NOW } from './fixtures'
import { memoryState } from './memstate'
import { port, portWorld } from './port'

function bare() {
  const w = portWorld()
  const mem = memoryState()
  const $: any = {
    ...port(w),
    state: mem,
    clock: { now: async () => NOW, sleep: async () => {}, every: () => ({ cancel: () => {} }) },
    ui: { status: () => {}, log: () => {}, open: async () => ({ isPlaced: true }) },
  }
  return { $, w }
}
const unconfigured = { host: '', serial: '', accessCode: '', model: '', helperPath: '', nozzle: '', studioDir: '', slicerPath: '' }
const E = (args: string) => ({ command: 'bambu', args, origin: { kind: 'composer' } }) as any

test('stopHelper closes the stdin of the live child, then signals it, and forgets it', async () => {
  const { $, w } = bare()
  attach('t7')
  await stopHelper($)
  expect(w.calls).toEqual(['end t7', 'signal t7 SIGTERM'])
  expect(liveToken()).toBeNull()
})

test('stopHelper with no live child does nothing', async () => {
  const { $, w } = bare()
  await stopHelper($)
  expect(w.calls).toEqual([])
})

test('a new boot stops the child an older boot left running', async () => {
  const { $, w } = bare()
  attach('old')
  await boot($, unconfigured)
  expect(w.calls).toContain('end old')
})

test('/bambu restart stops the live child and boots again', async () => {
  const { $, w } = bare()
  attach('old')
  const r = await onCommand($, E('restart'), unconfigured)
  expect(r.text).toContain('redémarrage')
  // boot runs in the background: let its awaits settle
  for (let i = 0; i < 200 && !w.calls.includes('end old'); i++) await Promise.resolve()
  expect(w.calls).toContain('end old')
})

test('/bambu restart without a config object is explained', async () => {
  const { $ } = bare()
  expect((await onCommand($, E('restart'))).text).toContain('indisponible')
})
