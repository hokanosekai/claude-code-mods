import type { Register } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import { register, sendHook } from '../hooks/register'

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

test('session.send is wired and prompt.compose is not', () => {
  const m = hooks()
  expect(m.has('session.send')).toBe(true)
  expect(m.has('prompt.compose')).toBe(false)
  expect(m.has('turn.start')).toBe(true)
  expect(m.has('turn.complete')).toBe(true)
})

test('a send to a crew-looking name is refused when routing cannot run, a foreign one is forwarded once', async () => {
  const { $, logs } = broken()
  const seen: unknown[] = []
  const next = async (x: unknown) => (seen.push(x), { isDelivered: true })
  const refused: any = await sendHook($, { to: 'infra', text: 'hi', origin: { kind: 'model' } }, next)
  expect(refused.isDelivered).toBe(false)
  expect(seen).toEqual([])
  expect(logs.length).toBeGreaterThan(0)
  const e = { to: 'planner.v2', text: 'hi', origin: { kind: 'model' } }
  expect(await sendHook($, e, next)).toEqual({ isDelivered: true })
  expect(seen).toEqual([e])
})

test('a config that cannot load does not throw in the send hook', async () => {
  const { $ } = broken()
  const seen: unknown[] = []
  const e = { to: 'planner.v2', text: 'hi', origin: { kind: 'model' } }
  expect(await sendHook($, e, async (x: unknown) => (seen.push(x), { isDelivered: true }))).toEqual({ isDelivered: true })
  expect(seen).toHaveLength(1)
})
