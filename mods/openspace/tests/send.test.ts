import { describe, expect, test } from 'claude-code/testing'

import { CAP, flush, Outbox, type Ctx } from '../hooks/send'

const wait = (ms: number) => new Promise<void>((r) => (globalThis as any).setTimeout(r, ms))

function fake(status = 204, fail = false) {
  const calls: { url: string; init: any }[] = []
  const store = new Map<string, unknown>()
  const $ = {
    http: { fetch: async (url: string, init: any) => { calls.push({ url, init }); if (fail) throw new Error('refused'); return { status, ok: status < 300, headers: {}, text: '' } } },
    store: { get: async (k: string) => store.get(k), set: async (k: string, v: unknown) => { store.set(k, v) } },
  }
  return { $, calls, store }
}
const ctxOf = (outbox: Outbox): Ctx => ({ tracker: null as any, outbox, port: 7477, token: 't0k', lastOk: null, flushing: false, sid: 's' })

describe('Outbox', () => {
  test('stamps pid, sid, epoch and a growing seq; skips null', () => {
    const o = new Outbox(42, 9)
    o.push('s1', { kind: 'turn', phase: 'start' })
    o.push('s1', null)
    o.push('s2', { kind: 'bye', reason: 'exit' })
    expect(o.take()).toEqual([
      { kind: 'turn', phase: 'start', pid: 42, sid: 's1', epoch: 9, seq: 0 },
      { kind: 'bye', reason: 'exit', pid: 42, sid: 's2', epoch: 9, seq: 1 },
    ])
    expect(o.size).toBe(0)
  })
  test('keeps the newest CAP events and counts the rest as dropped', () => {
    const o = new Outbox(1, 1)
    for (let i = 0; i < CAP + 7; i++) o.push('s', { kind: 'turn', phase: 'start' })
    expect(o.size).toBe(CAP)
    expect(o.overflow).toBe(7)
  })
})

describe('flush', () => {
  test('POSTs JSON with the token to the daemon', async () => {
    const { $, calls } = fake()
    const o = new Outbox(42, 1)
    o.push('s', { kind: 'turn', phase: 'start' })
    const ctx = ctxOf(o)
    await flush($, ctx)
    expect(calls[0]?.url).toBe('http://127.0.0.1:7477/ingest')
    expect(calls[0]?.init.method).toBe('POST')
    expect(calls[0]?.init.headers).toEqual({ 'Content-Type': 'application/json', 'X-Openspace-Token': 't0k' })
    expect(JSON.parse(calls[0]?.init.body)[0].kind).toBe('turn')
    expect(ctx.lastOk).toBe(true)
  })
  test('nothing to send, nothing sent', async () => {
    const { $, calls } = fake()
    await flush($, ctxOf(new Outbox(1, 1)))
    expect(calls.length).toBe(0)
  })
  test('a refused fetch drops the batch, counts it, never throws', async () => {
    const { $, store } = fake(204, true)
    const o = new Outbox(1, 1)
    o.push('s', { kind: 'turn', phase: 'start' })
    o.push('s', { kind: 'turn', phase: 'start' })
    const ctx = ctxOf(o)
    await flush($, ctx)
    expect(ctx.lastOk).toBe(false)
    expect(store.get('dropped')).toBe(2)
    expect(o.size).toBe(0)
  })
})

describe('overflow', () => {
  test('cap overflow is counted as dropped by flush, even with an empty batch', async () => {
    const { $, store } = fake()
    const o = new Outbox(1, 1)
    for (let i = 0; i < CAP + 4; i++) o.push('s', { kind: 'turn', phase: 'start' })
    o.take()
    expect(o.overflow).toBe(4)
    await flush($, ctxOf(o))
    expect(store.get('dropped')).toBe(4)
    expect(o.overflow).toBe(0)
  })
})

describe('flush in flight', () => {
  test('a flush asked during another runs once more afterwards', async () => {
    const calls: any[] = []
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => (release = r))
    const $ = {
      http: { fetch: async (_u: string, init: any) => { calls.push(JSON.parse(init.body)); if (calls.length === 1) await gate; return { status: 204 } } },
      store: { get: async () => 0, set: async () => {} },
    }
    const o = new Outbox(1, 1)
    o.push('s', { kind: 'turn', phase: 'start' })
    const ctx = ctxOf(o)
    const first = flush($, ctx)
    await wait(5)
    o.push('s', { kind: 'bye', reason: 'exit' })
    await flush($, ctx)
    release()
    await first
    expect(calls.length).toBe(2)
    expect(calls[1][0].kind).toBe('bye')
  })
})
