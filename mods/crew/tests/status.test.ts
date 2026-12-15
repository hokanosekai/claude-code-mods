import { describe, expect, test } from 'claude-code/testing'

import { commandHook } from '../hooks/register'
import { resetStarted } from '../hooks/lifecycle'
import { armTicker, refreshStatus, stopTicker } from '../hooks/status'
import { live, putLead, put, setup, NOW } from './crew-world'
import { port } from './harness'

// The session is pid 1000, procStart file:1000 (crew-world); another session is pid 2000.
const ME1 = { pid: 1000, procStart: 'file:1000', sessionId: 's1', address: '' }
const OTHER = { pid: 2000, procStart: 'file:2000', sessionId: 's2', address: '' }
const mine = (scope: string) => live(scope, 1000, { owner: ME1 })
const theirs = (scope: string) => live(scope, 2000, { owner: OTHER })
const last = (w: any) => w.statuses?.at(-1)
const refresh = async (w: any) => (resetStarted(), refreshStatus(port(w)), await refreshStatus(port(w)), last(w))

describe('status text', () => {
  test('lead', async () => {
    const w = setup()
    putLead(w, ME1)
    expect(await refresh(w)).toBe('★ crew lead')
  })
  test('lead that owns a scope', async () => {
    const w = setup()
    putLead(w, ME1)
    put(w, mine('infra'))
    expect(await refresh(w)).toBe('★ crew lead · infra')
  })
  test('scope, not lead', async () => {
    const w = setup()
    put(w, mine('infra'))
    putLead(w, OTHER)
    expect(await refresh(w)).toBe('crew infra')
  })
  test('lead elsewhere, with its scope label', async () => {
    const w = setup()
    put(w, theirs('web'))
    putLead(w, OTHER)
    expect(await refresh(w)).toBe('crew · lead: web')
  })
  test('lead elsewhere, without a scope: pid', async () => {
    const w = setup()
    putLead(w, OTHER)
    expect(await refresh(w)).toBe('crew · lead: pid 2000')
  })
  test('cleared when nothing', async () => {
    const w = setup()
    expect(await refresh(w)).toBe('')
  })
  test('cleared without an identity', async () => {
    const w = setup()
    putLead(w, ME1)
    w.files.delete('/home/u/.claude/sessions/1000.json')
    expect(await refresh(w)).toBe('')
  })
  test('a pid with another start time is not me', async () => {
    const w = setup()
    putLead(w, { ...ME1, procStart: 'file:999' })
    expect(await refresh(w)).toBe('crew · lead: pid 1000')
  })
  test('never calls process.run, never throws', async () => {
    const w = setup()
    putLead(w, ME1)
    await refresh(w)
    expect(w.execs).toEqual([])
    const broken: any = { process: { hookEnv: async () => { throw new Error('x') } }, ui: { status: () => {} } }
    await refreshStatus(broken)
  })
})

describe('status refresh points', () => {
  test('/crew lead --take makes the taker the lead', async () => {
    const w = setup()
    putLead(w, OTHER)
    w.files.set('/home/u/.claude/sessions/2000.json', JSON.stringify({ procStart: '2000' }))
    resetStarted()
    const r = await commandHook(port(w), { args: 'lead --take', origin: { kind: 'composer' } })
    expect(r.text).toContain('you are now the lead')
    expect(last(w)).toBe('★ crew lead')
  })
  test('the timer refreshes and stopTicker cancels it', async () => {
    const w = setup()
    putLead(w, OTHER)
    let tick: () => void = () => {}
    let cancelled = 0
    const $ = port(w)
    $.clock.every = (ms: number, fn: () => void) => ((tick = fn), expect(ms).toBe(20_000), { cancel: () => void cancelled++ })
    armTicker($)
    resetStarted()
    tick()
    await new Promise((r) => setTimeout(r, 20))
    expect(last(w)).toBe('crew · lead: pid 2000')
    stopTicker()
    expect(cancelled).toBe(1)
  })
})
