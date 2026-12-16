import { describe, expect, test } from 'claude-code/testing'

import { resetExiting } from '../hooks/exit'
import { exitIfIdle, noteTurn, resetIdle, touchIdle } from '../hooks/idle'
import { resetStarted } from '../hooks/lifecycle'
import { armTicker, stopTicker } from '../hooks/status'
import { cfg, live, NOW, put, putLead, setup } from './crew-world'
import { port } from './harness'

const ME1 = { pid: 1000, procStart: 'file:1000', sessionId: 's1', address: '' }
const MIN = 60_000
const fresh = () => (resetStarted(), resetExiting(), resetIdle())
const eph = (w: any) => put(w, live('x-a', 1000, { owner: ME1, kind: 'ephemeral' }))
const c = (min: number) => cfg({ ephemeralIdleMin: min })

describe('exitIfIdle', () => {
  test('an ephemeral idle for the whole delay runs /exit once', async () => {
    fresh()
    const w = setup()
    eph(w)
    const $ = port(w)
    await touchIdle($)
    w.now += 119 * MIN
    await exitIfIdle($, c(120))
    expect(w.commands).toBeUndefined()
    w.now += 1 * MIN
    await exitIfIdle($, c(120))
    await exitIfIdle($, c(120))
    expect(w.commands).toEqual([{ command: 'exit' }])
    expect(w.logs.some((l) => l.includes('idle'))).toBe(true)
    fresh()
  })
  test('a turn start or complete restarts the delay', async () => {
    fresh()
    const w = setup()
    eph(w)
    const $ = port(w)
    await touchIdle($)
    w.now += 100 * MIN
    await noteTurn($, 'start', {})
    await noteTurn($, 'complete', {})
    w.now += 100 * MIN
    await exitIfIdle($, c(120))
    expect(w.commands).toBeUndefined()
    w.now += 20 * MIN
    await exitIfIdle($, c(120))
    expect(w.commands).toEqual([{ command: 'exit' }])
    fresh()
  })
  test('never mid-turn, however long, then the delay counts from its end', async () => {
    fresh()
    const w = setup()
    eph(w)
    const $ = port(w)
    await noteTurn($, 'start', {})
    w.now += 500 * MIN
    await exitIfIdle($, c(120))
    expect(w.commands).toBeUndefined()
    await noteTurn($, 'complete', {})
    w.now += 119 * MIN
    await exitIfIdle($, c(120))
    expect(w.commands).toBeUndefined()
    fresh()
  })
  test('the lead is never idle-closed, even on an ephemeral entry', async () => {
    fresh()
    const w = setup()
    eph(w)
    putLead(w, ME1)
    const $ = port(w)
    await touchIdle($)
    w.now += 1440 * MIN
    await exitIfIdle($, c(1))
    expect(w.commands).toBeUndefined()
    fresh()
  })
  test('a subagent still running after the main turn keeps the session busy', async () => {
    fresh()
    const w = setup()
    eph(w)
    const $ = port(w)
    await noteTurn($, 'start', {})
    await noteTurn($, 'start', { agentId: 'bg' })
    await noteTurn($, 'complete', {})
    w.now += 500 * MIN
    await exitIfIdle($, c(120))
    expect(w.commands).toBeUndefined()
    await noteTurn($, 'complete', { agentId: 'bg' })
    w.now += 119 * MIN
    await exitIfIdle($, c(120))
    expect(w.commands).toBeUndefined()
    w.now += 1 * MIN
    await exitIfIdle($, c(120))
    expect(w.commands).toEqual([{ command: 'exit' }])
    fresh()
  })
  test('a subagent turn counts as activity but does not make the main loop busy', async () => {
    fresh()
    const w = setup()
    eph(w)
    const $ = port(w)
    await touchIdle($)
    w.now += 100 * MIN
    await noteTurn($, 'start', { agentId: 'a1' })
    await noteTurn($, 'complete', { agentId: 'a1' })
    w.now += 100 * MIN
    await exitIfIdle($, c(120))
    expect(w.commands).toBeUndefined()
    fresh()
  })
  test('0 disables, a configured scope and a non-crew session are never idle-closed', async () => {
    fresh()
    const w = setup()
    const $ = port(w)
    eph(w)
    await touchIdle($)
    w.now += 1440 * MIN
    await exitIfIdle($, c(0))
    await exitIfIdle($, null)
    expect(w.commands).toBeUndefined()
    fresh()
    const w2 = setup()
    put(w2, live('web', 1000, { owner: ME1 }))
    await touchIdle(port(w2))
    w2.now += 1440 * MIN
    await exitIfIdle(port(w2), c(1))
    expect(w2.commands).toBeUndefined()
    const w3 = setup()
    await touchIdle(port(w3))
    w3.now += 1440 * MIN
    await exitIfIdle(port(w3), c(1))
    expect(w3.commands).toBeUndefined()
    fresh()
  })
  test('another session ephemeral entry is left alone', async () => {
    fresh()
    const w = setup()
    put(w, live('x-b', 2000, { kind: 'ephemeral' }))
    const $ = port(w)
    await touchIdle($)
    w.now += 1440 * MIN
    await exitIfIdle($, c(1))
    expect(w.commands).toBeUndefined()
    fresh()
  })
  test('never throws, and a refused /exit is retried next tick', async () => {
    fresh()
    const w = setup()
    eph(w)
    const $ = port(w)
    await touchIdle($)
    w.now += 10 * MIN
    w.commandFails = true
    await exitIfIdle($, c(5))
    w.commandFails = false
    await exitIfIdle($, c(5))
    expect(w.commands).toEqual([{ command: 'exit' }])
    await exitIfIdle({} as any, c(5))
    fresh()
  })
  test('the ticker drives it with the current config', async () => {
    fresh()
    const w = setup()
    eph(w)
    const $ = port(w)
    let tick: () => void = () => {}
    $.clock.every = (_ms: number, fn: () => void) => ((tick = fn), { cancel: () => {} })
    armTicker($, async () => c(5))
    await touchIdle($)
    w.now += 6 * MIN
    tick()
    await new Promise((r) => setTimeout(r, 30))
    expect(w.commands).toEqual([{ command: 'exit' }])
    stopTicker()
    fresh()
  })
})
