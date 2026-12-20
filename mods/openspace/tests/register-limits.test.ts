import type { Register } from 'claude-code'
import { expect, test } from 'claude-code/testing'

import { register } from '../hooks/register'

const wait = (ms: number) => new Promise<void>((r) => (globalThis as any).setTimeout(r, ms))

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

test('the heartbeat carries the plan limits, and leaves the field out when the read fails', async () => {
  const posts: any[] = []
  const timers: (() => void)[] = []
  const at = '2026-12-20T20:00:00.000Z'
  let usage: () => Promise<any> = async () => ({ cost: { usd: 1 }, rateLimits: [{ kind: 'five_hour', percentUsed: 23, resetsAt: at }] })
  const $: any = {
    process: { hookEnv: async () => ({ CLAUDE_PID: '4303', CLAUDE_CODE_SESSION_ID: 's23' }) },
    env: { get: async () => undefined },
    fs: { read: async () => 't', exists: async () => false },
    clock: { now: async () => 1, every: (_ms: number, cb: () => void) => void timers.push(cb) },
    command: { register: async () => {} },
    session: { id: async () => 's23', cwd: async () => '/w', usage: () => usage() },
    agent: { list: async () => [] },
    http: { fetch: async (_u: string, init: any) => (posts.push(JSON.parse(init.body)), { status: 204 }) },
    store: { get: async () => 0, set: async () => {} },
  }
  const m = hooks()
  await m.get('session.start')!($, { cwd: '/w' }, async () => ({}))
  await wait(10)
  // timers: 0 is the flush, 1 the heartbeat
  timers[1]?.()
  await wait(20)
  timers[0]?.()
  await wait(20)
  const hbs = () => posts.flat().filter((b: any) => b.kind === 'hb')
  expect(hbs().at(-1).limits).toEqual([{ kind: 'five_hour', pct: 23, resetsAt: Date.parse(at) }])
  usage = async () => {
    throw new Error('no usage')
  }
  timers[1]?.()
  await wait(20)
  timers[0]?.()
  await wait(20)
  expect('limits' in hbs().at(-1)).toBe(false)
})
