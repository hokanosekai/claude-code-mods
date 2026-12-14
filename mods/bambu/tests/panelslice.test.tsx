import { expect, test } from 'claude-code/testing'

import { PANE_ID } from '../hooks/panel'
import type { HelperStatus, PrinterState } from '../types'
import { NOW, printing } from './fixtures'
import { memoryState } from './memstate'

const PANE = {
  plugin: 'bambu',
  component: 'Pane',
  requestId: PANE_ID,
  props: { title: 'Bambu', isFocused: false, bodyColumns: 46, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} },
} as const

const running: HelperStatus = { phase: 'running', detail: null, version: '0.2.0' }

function seed(on: any, values: { printers: Record<string, PrinterState>; slices: Record<string, unknown> }, helper: HelperStatus = running) {
  on('clock.now', () => ({ value: NOW }))
  const st = memoryState()
  const keys: Record<string, [string, unknown]> = { printers: ['p1', values.printers], helper: ['h2', helper], tick: ['t1', NOW], slices: ['s1', values.slices] }
  on('state.get', async (_$: any, e: any) => {
    const k = e.plugin === 'bambu' ? keys[e.key] : undefined
    if (k && k[1] !== undefined) return { value: { value: { shape: k[0], value: k[1] }, version: 1 } }
    return { value: await st.get(e) }
  })
}

const JOB = '0123456789abcdef'
const job = { jobId: JOB, state: 'running', percent: 50, message: 'Generating G-code', error: null, result: null }

test('a running slice shows a text bar and its percent', async ($, on) => {
  seed(on, { printers: { main: printing() }, slices: { [JOB]: job } })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /DÉCOUPE · Generating G-code/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /█+░+ 50%/ })).toBeTruthy()
  await ui.unmount()
})

test('a done slice shows time and grams per filament', async ($, on) => {
  const done = {
    ...job, state: 'done', percent: 100,
    result: { sliceId: 's_0123456789ab', sha256: 'a'.repeat(64), plates: [{ index: 1, timeSec: 3720, grams: [20.1, 5.4], warnings: [] }], machine: 'M', process: 'P', filaments: ['F'], overrides: [], warnings: [] },
  }
  seed(on, { printers: { main: printing() }, slices: { [JOB]: done } })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /1h02 · 20\.1 g \+ 5\.4 g/ })).toBeTruthy()
  await ui.unmount()
})

test('no printer: says so, and a slice still shows', async ($, on) => {
  seed(on, { printers: {}, slices: { [JOB]: job } }, { phase: 'no_printer', detail: null, version: '0.2.0' })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /Imprimante non configurée/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /█+░+ 50%/ })).toBeTruthy()
  await ui.unmount()
})
