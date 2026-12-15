import type { Register } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import { composeHook, register, sendHook } from '../hooks/register'

function hooks(): Map<string, Function> {
  const m = new Map<string, Function>()
  const on = ((event: string, ...args: unknown[]) => {
    const cb = args.at(-1)
    if (typeof cb === 'function' && !m.has(event)) m.set(event, cb)
    return { catch: () => {} }
  }) as unknown as Parameters<Register>[0]
  register(on, {} as Parameters<Register>[1])
  return m
}

// A $ whose every call rejects: loading the config already fails.
const broken = () => {
  const logs: string[] = []
  const $: any = new Proxy({ ui: { log: (t: string) => void logs.push(String(t)) } } as any, {
    get: (t, k) => (k in t ? (t as any)[k] : new Proxy({}, { get: () => () => Promise.reject(new Error('down')) })),
  })
  return { $, logs }
}

test('session.send and prompt.compose are wired', () => {
  const m = hooks()
  expect(m.has('session.send')).toBe(true)
  expect(m.has('prompt.compose')).toBe(true)
})

test('a failing send hook logs and forwards the original event once', async () => {
  const { $, logs } = broken()
  const e = { to: 'infra', text: 'hi', origin: { kind: 'model' } }
  const seen: unknown[] = []
  const r = await sendHook($, e, async (x: unknown) => (seen.push(x), { isDelivered: true }))
  expect(r).toEqual({ isDelivered: true })
  expect(seen).toEqual([e])
  expect(logs.some((l) => l.includes('send routing failed'))).toBe(true)
})

test('a failing compose hook logs and forwards the original event once', async () => {
  const { $, logs } = broken()
  const seen: unknown[] = []
  const r = await composeHook($, { model: 'm' }, async (x: unknown) => (seen.push(x), { sections: [] }))
  expect(r).toEqual({ sections: [] })
  expect(seen).toHaveLength(1)
  expect(logs.some((l) => l.includes('prompt section failed'))).toBe(true)
})
