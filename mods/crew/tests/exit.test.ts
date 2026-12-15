import { describe, expect, test } from 'claude-code/testing'

import { exitIfRequested, resetExiting } from '../hooks/exit'
import { resetStarted } from '../hooks/lifecycle'
import { close } from '../hooks/close'
import { armTicker, stopTicker } from '../hooks/status'
import { live, ME, NOW, put, setup } from './crew-world'
import { port } from './harness'

const ME1 = { pid: 1000, procStart: 'file:1000', sessionId: 's1', address: '' }
const fresh = () => (resetStarted(), resetExiting())

describe('exitIfRequested', () => {
  test('a flagged entry of this session runs /exit once, however many ticks', async () => {
    fresh()
    const w = setup()
    put(w, live('web', 1000, { owner: ME1, closeRequestedAt: NOW }))
    await exitIfRequested(port(w))
    await exitIfRequested(port(w))
    expect(w.commands).toEqual([{ command: 'exit' }])
    fresh()
  })
  test('no flag, or a flag on another session, does nothing', async () => {
    fresh()
    const w = setup()
    put(w, live('web', 1000, { owner: ME1 }))
    put(w, live('infra', 2000, { closeRequestedAt: NOW }))
    await exitIfRequested(port(w))
    expect(w.commands).toBeUndefined()
  })
  test('a refused /exit is logged and retried on the next tick', async () => {
    fresh()
    const w = setup()
    put(w, live('web', 1000, { owner: ME1, closeRequestedAt: NOW }))
    w.commandFails = true
    await exitIfRequested(port(w))
    expect(w.logs.some((l) => l.includes('/exit did not run'))).toBe(true)
    w.commandFails = false
    await exitIfRequested(port(w))
    expect(w.commands).toEqual([{ command: 'exit' }])
    fresh()
  })
  test('end to end: close flags the entry, the target ticker exits', async () => {
    fresh()
    const w = setup()
    put(w, live('web', 1000, { owner: ME1, address: undefined } as any))
    const r = await close(port(w), 'web', { kind: 'user' }, { now: NOW })
    expect(r.message).toContain('close requested')
    let tick: () => void = () => {}
    const $ = port(w)
    $.clock.every = (_ms: number, fn: () => void) => ((tick = fn), { cancel: () => {} })
    armTicker($)
    tick()
    await new Promise((res) => setTimeout(res, 30))
    expect(w.commands).toEqual([{ command: 'exit' }])
    stopTicker()
    fresh()
  })
})
