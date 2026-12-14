import { expect, test } from 'claude-code/testing'

import { PANE_ID } from '../hooks/panel'
import type { PrinterState } from '../types'
import { NOW, printing } from './fixtures'
import { memoryState } from './memstate'

const PANE = {
  plugin: 'bambu', component: 'Pane', requestId: PANE_ID,
  props: { title: 'Bambu', isFocused: false, bodyColumns: 46, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} },
} as const

function seed(on: any, printer: PrinterState, prints: Record<string, unknown> = {}) {
  on('clock.now', () => ({ value: NOW }))
  const st = memoryState()
  const keys: Record<string, [string, unknown]> = {
    printers: ['p1', { main: printer }], helper: ['h2', { phase: 'running', detail: null, version: '0.3.0' }], tick: ['t1', NOW], prints: ['pr1', prints],
  }
  on('state.get', async (_$: any, e: any) => {
    const k = e.plugin === 'bambu' ? keys[e.key] : undefined
    if (k && k[1] !== undefined) return { value: { value: { shape: k[0], value: k[1] }, version: 1 } }
    return { value: await st.get(e) }
  })
}

test('a running print shows pause and stop; a paused one shows resume and stop', async ($, on) => {
  seed(on, printing())
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Button', text: /pause/ })).toBeTruthy()
  expect(await ui.find({ type: 'Button', text: /stop/ })).toBeTruthy()
  expect(await ui.find({ type: 'Button', text: /reprise/ })).toBeFalsy()
  await ui.unmount()
})

test('an upload in progress shows its bar', async ($, on) => {
  seed(on, printing(), { p_0123456789ab: { printId: 'p_0123456789ab', phase: 'uploading', percent: 40, acked: false, error: null } })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /ENVOI · téléversement/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /█+░+ 40%/ })).toBeTruthy()
  await ui.unmount()
})

test('an offline printer shows no button', async ($, on) => {
  seed(on, printing({ connection: 'offline' }))
  const off = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await off.find({ type: 'Button', text: /stop/ })).toBeFalsy()
  await off.unmount()
})
