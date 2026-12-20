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
  await wait(10)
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

const never = () => new Promise<never>(() => {})

test('session.start, turn.start and turn.complete resolve while every engine call hangs', async () => {
  const $: any = {
    process: { hookEnv: never },
    env: { get: never },
    fs: { read: never, exists: never },
    clock: { now: never, every: () => {}, after: () => ({ cancel: () => {} }) },
    command: { register: never },
    session: { id: never, cwd: never, usage: never },
    http: { fetch: never },
    store: { get: never, set: never },
  }
  const m = hooks()
  const seen: string[] = []
  const next = (n: string) => async (x: unknown) => (seen.push(n), x)
  await m.get('session.start')!($, { cwd: '/w' }, next('start'))
  await m.get('turn.start')!($, {}, next('turn'))
  await m.get('turn.complete')!($, { reason: 'stop' }, next('complete'))
  expect(seen).toEqual(['start', 'turn', 'complete'])
})

test('a repo found after the budget follows as a second session body', async () => {
  const posts: any[] = []
  const afters: (() => void)[] = []
  let release: (v: boolean) => void = () => {}
  const $: any = {
    process: { hookEnv: async () => ({ CLAUDE_PID: '4304', CLAUDE_CODE_SESSION_ID: 's24' }) },
    env: { get: async () => undefined },
    fs: { read: async () => 't', exists: (p: string) => (p === '/work/mono/app/.git' ? new Promise<boolean>((r) => (release = r)) : Promise.resolve(p === '/work/mono/.git')) },
    clock: { now: async () => 1, every: () => {}, after: (_ms: number, fn: () => void) => (afters.push(fn), { cancel: () => {} }) },
    command: { register: async () => {} },
    session: { id: async () => 's24', cwd: async () => '/work/mono/app', usage: async () => ({}) },
    http: { fetch: async (_u: string, init: any) => (posts.push(JSON.parse(init.body)), { status: 204 }) },
    store: { get: async () => 0, set: async () => {} },
  }
  const m = hooks()
  await m.get('session.start')!($, { cwd: '/work/mono/app' }, async () => ({}))
  await wait(10)
  afters[0]!()
  release(false)
  await wait(10)
  await m.get('session.end')!($, { reason: 'exit' }, async () => ({}))
  await wait(20)
  const sessions = posts.flat().filter((b: any) => b.kind === 'session')
  expect(sessions.map((b: any) => b.repo)).toEqual(['app', 'mono'])
})
