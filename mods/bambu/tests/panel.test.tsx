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

const running: HelperStatus = { phase: 'running', detail: null, version: '0.1.0', crashes: [] }

// A test's `$` has no state port: the engine's state events are answered from an in-memory one, which the
// mod's own draw reads through `$.state.get`.
function seed(on: any, values: { printers?: Record<string, PrinterState>; helper?: HelperStatus; tick?: number }) {
  on('clock.now', () => ({ value: NOW }))
  const st = memoryState()
  const keys: Record<string, [string, unknown]> = { printers: ['p1', values.printers], helper: ['h1', values.helper], tick: ['t1', values.tick] }
  on('state.get', async (_$: any, e: any) => {
    const k = e.plugin === 'bambu' ? keys[e.key] : undefined
    if (k && k[1] !== undefined) return { value: { value: { shape: k[0], value: k[1] }, version: 1 } }
    return { value: await st.get(e) }
  })
}

test('printing: header, job card, temps, AMS slots, footer', async ($, on) => {
  seed(on, { printers: { main: printing() }, helper: running, tick: NOW })
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Text', text: /^BAMBU · P1S · en ligne$/ }))?.text).toBe('BAMBU · P1S · en ligne')
    expect(await ui.find({ type: 'Text', text: /IMPRESSION · 62%/ })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /benchy_PLA\.3mf · plate 1 · c87\/140/ })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /buse 220\/220°/ })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /PETG HF/ })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /il y a 2s/ })).toBeTruthy()
    await ui.unmount()
  }
})

test('unconfigured: tells how to configure', async ($, on) => {
  seed(on, { tick: NOW })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /\/plugin configure bambu/ })).toBeTruthy()
  await ui.unmount()
})

test('offline: last state kept, marked offline', async ($, on) => {
  seed(on, { printers: { main: printing({ connection: 'offline', lastMessageAt: NOW - 180_000 }) }, helper: running, tick: NOW })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /hors ligne depuis 3 min/ })).toBeTruthy()
  await ui.unmount()
})

test('another pane is left to the engine', async ($, on) => {
  on('ui.render', ($: any, e: any) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })
  const ui = await $.ui.mount({ ...PANE, requestId: 'other', surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /engine/ }))?.text).toBe('engine')
  await ui.unmount()
})

test('a frozen tick never shows a stale freshness: the clock is used instead', async ($, on) => {
  seed(on, { printers: { main: printing() }, helper: running, tick: NOW - 60_000 })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /il y a 2s/ })).toBeTruthy()
  await ui.unmount()
})
