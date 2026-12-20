import type { Register } from 'claude-code'
import { expect, test } from 'claude-code/testing'

import { register } from '../hooks/register'

const wait = (ms: number) => new Promise<void>((r) => (globalThis as any).setTimeout(r, ms))

// Own file: register.ts keeps its context at module level, so a test that drives the heartbeat timers needs a module instance of its own.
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

test('the heartbeat sends a subagent task once per change, never its prompt or input', async () => {
  const posts: any[] = []
  const timers: (() => void)[] = []
  let label = 'reading the router'
  const $: any = {
    process: { hookEnv: async () => ({ CLAUDE_PID: '4302', CLAUDE_CODE_SESSION_ID: 's22' }) },
    env: { get: async () => undefined },
    fs: { read: async () => 't', exists: async () => false },
    clock: { now: async () => 1, every: (_ms: number, cb: () => void) => void timers.push(cb) },
    command: { register: async () => {} },
    session: { id: async () => 's22', cwd: async () => '/w', usage: async () => ({}) },
    agent: { list: async () => [{ id: 'a1', type: 'Explore', description: 'find walls', status: 'running', label }] },
    http: { fetch: async (_u: string, init: any) => (posts.push(JSON.parse(init.body)), { status: 204 }) },
    store: { get: async () => 0, set: async () => {} },
  }
  const m = hooks()
  await m.get('session.start')!($, { cwd: '/w' }, async () => ({}))
  // timers: 0 is the flush, 1 the heartbeat
  timers[1]?.()
  await wait(20)
  timers[1]?.()
  await wait(20)
  label = 'writing the summary'
  timers[1]?.()
  await wait(20)
  timers[0]?.()
  await wait(20)
  const all = posts.flat()
  expect(all.filter((b: any) => b.kind === 'agent' && b.phase === 'task').map((b: any) => b.text)).toEqual(['reading the router', 'writing the summary'])
  const lastHb = all.filter((b: any) => b.kind === 'hb').at(-1)
  expect(lastHb.agents[0]).toMatchObject({ agentId: 'a1', task: 'writing the summary' })
})
