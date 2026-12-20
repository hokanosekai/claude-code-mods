import type { Register } from 'claude-code'
import { expect, test } from 'claude-code/testing'

import { register } from '../hooks/register'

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

test('session.start and tool.call reach the daemon as one batch with the token', async () => {
  const posts: { url: string; init: any }[] = []
  const timers: (() => void)[] = []
  const $: any = {
    process: { hookEnv: async () => ({ CLAUDE_PID: '4242', CLAUDE_CODE_SESSION_ID: 'sess-1' }) },
    env: { get: async (k: string) => (k === 'HOME' ? '/home/me' : undefined) },
    fs: { read: async () => 'tok-123\n' },
    clock: { now: async () => 1797769652192.5, every: (_ms: number, cb: () => void) => void timers.push(cb) },
    command: { register: async () => {} },
    session: { id: async () => 'sess-1', cwd: async () => '/work/infra', usage: async () => ({ cost: { usd: 0 } }) },
    http: { fetch: async (url: string, init: any) => (posts.push({ url, init }), { status: 204, ok: true, headers: {}, text: '' }) },
    store: { get: async () => 0, set: async () => {} },
  }
  const m = hooks()
  for (const ev of ['session.start', 'tool.call', 'tool.check', 'turn.complete', 'agent.spawn', 'session.end']) expect(m.has(ev)).toBe(true)
  const seen: unknown[] = []
  const next = async (x: unknown) => (seen.push(x), {})
  await m.get('session.start')!($, { cwd: '/work/infra' }, next)
  await m.get('tool.call')!($, { tool: 'Bash', tool_use_id: 'c1' }, next)
  expect(seen.length).toBe(2)
  timers[0]()
  await new Promise((r) => setTimeout(r, 20))
  expect(posts.length).toBe(1)
  expect(posts[0].url).toBe('http://127.0.0.1:7477/ingest')
  expect(posts[0].init.headers['X-Openspace-Token']).toBe('tok-123')
  const batch = JSON.parse(posts[0].init.body)
  expect(batch.find((b: any) => b.kind === 'session')).toMatchObject({ cwdName: 'infra', pid: 4242, sid: 'sess-1', epoch: 1797769652192 })
  expect(batch.find((b: any) => b.kind === 'tool' && b.phase === 'start')).toMatchObject({ id: 'c1', tool: 'Bash' })
})

test('a tool.call whose next throws ends its call as denied and rethrows', async () => {
  const posts: any[] = []
  const timers: (() => void)[] = []
  const $: any = {
    process: { hookEnv: async () => ({ CLAUDE_PID: '4243', CLAUDE_CODE_SESSION_ID: 's2' }) },
    env: { get: async () => undefined },
    fs: { read: async () => 't' },
    clock: { now: async () => 1, every: (_ms: number, cb: () => void) => void timers.push(cb) },
    command: { register: async () => {} },
    session: { id: async () => 's2', cwd: async () => '/w', usage: async () => ({}) },
    http: { fetch: async (_u: string, init: any) => (posts.push(JSON.parse(init.body)), { status: 204 }) },
    store: { get: async () => 0, set: async () => {} },
  }
  const m = hooks()
  await m.get('session.start')!($, { cwd: '/w' }, async () => ({}))
  await m.get('tool.check')!($, { tool: 'Bash', tool_use_id: 'c9' }, async () => ({ decision: 'ask' }))
  await m.get('classic.PermissionRequest')!($, { tool_name: 'Bash', tool_input: {} }, async () => ({}))
  let threw = false
  try {
    await m.get('tool.call')!($, { tool: 'Bash', tool_use_id: 'c9' }, async () => { throw new Error('boom') })
  } catch { threw = true }
  expect(threw).toBe(true)
  await m.get('session.end')!($, { reason: 'exit' }, async () => ({}))
  await new Promise((r) => setTimeout(r, 20))
  const all = posts.flat()
  expect(all.find((b: any) => b.kind === 'perm' && b.phase === 'settled')).toMatchObject({ id: 'c9', denied: true })
})

test('session.receive from a peer emits msg in, others do not, and the delivery always goes on', async () => {
  const posts: any[] = []
  const $: any = {
    process: { hookEnv: async () => ({ CLAUDE_PID: '4244', CLAUDE_CODE_SESSION_ID: 's3' }) },
    env: { get: async () => undefined },
    fs: { read: async () => 't' },
    clock: { now: async () => 1, every: () => {} },
    command: { register: async () => {} },
    session: { id: async () => 's3', cwd: async () => '/w', usage: async () => ({}) },
    http: { fetch: async (_u: string, init: any) => (posts.push(JSON.parse(init.body)), { status: 204 }) },
    store: { get: async () => 0, set: async () => {} },
  }
  const m = hooks()
  expect(m.has('session.receive')).toBe(true)
  await m.get('session.start')!($, { cwd: '/w' }, async () => ({}))
  const seen: unknown[] = []
  const next = async (x: unknown) => (seen.push(x), {})
  await m.get('session.receive')!($, { origin: { kind: 'bridge' }, text: 'secret text' }, next)
  await m.get('session.receive')!($, { origin: { kind: 'peer-send-message' }, text: 'secret text' }, next)
  await m.get('session.receive')!($, { origin: { kind: 'peer' }, text: 'secret text' }, next)
  expect(seen.length).toBe(3)
  await m.get('session.end')!($, { reason: 'exit' }, async () => ({}))
  await new Promise((r) => setTimeout(r, 20))
  const all = posts.flat()
  expect(all.filter((b: any) => b.kind === 'msg').length).toBe(2)
  expect(JSON.stringify(all)).not.toContain('secret text')
})

test('a tool.call from an unknown agent looks it up once and emits agent start without blocking', async () => {
  const posts: any[] = []
  let listed = 0
  const $: any = {
    process: { hookEnv: async () => ({ CLAUDE_PID: '4245', CLAUDE_CODE_SESSION_ID: 's4' }) },
    env: { get: async () => undefined },
    fs: { read: async () => 't' },
    clock: { now: async () => 1, every: () => {} },
    command: { register: async () => {} },
    session: { id: async () => 's4', cwd: async () => '/w', usage: async () => ({}) },
    agent: { list: async () => (listed++, [{ id: 'ag9', type: 'Explore', description: 'late', status: 'running' }]) },
    http: { fetch: async (_u: string, init: any) => (posts.push(JSON.parse(init.body)), { status: 204 }) },
    store: { get: async () => 0, set: async () => {} },
  }
  const m = hooks()
  await m.get('session.start')!($, { cwd: '/w' }, async () => ({}))
  await m.get('tool.call')!($, { tool: 'Read', tool_use_id: 'x1', agentId: 'ag9' }, async () => ({}))
  await m.get('tool.call')!($, { tool: 'Read', tool_use_id: 'x2', agentId: 'ag9' }, async () => ({}))
  await new Promise((r) => setTimeout(r, 20))
  expect(listed).toBe(1)
  await m.get('session.end')!($, { reason: 'exit' }, async () => ({}))
  await new Promise((r) => setTimeout(r, 20))
  const starts = posts.flat().filter((b: any) => b.kind === 'agent' && b.phase === 'start')
  expect(starts.length).toBe(1)
  expect(starts[0]).toMatchObject({ agentId: 'ag9', type: 'Explore', desc: 'late' })
})

test('tool.judge settles an auto-mode allow and returns the verdict untouched', async () => {
  const posts: any[] = []
  const $: any = {
    process: { hookEnv: async () => ({ CLAUDE_PID: '4246', CLAUDE_CODE_SESSION_ID: 's5' }) },
    env: { get: async () => undefined },
    fs: { read: async () => 't' },
    clock: { now: async () => 1, every: () => {} },
    command: { register: async () => {} },
    session: { id: async () => 's5', cwd: async () => '/w', usage: async () => ({}) },
    http: { fetch: async (_u: string, init: any) => (posts.push(JSON.parse(init.body)), { status: 204 }) },
    store: { get: async () => 0, set: async () => {} },
  }
  const m = hooks()
  expect(m.has('tool.judge')).toBe(true)
  expect(m.has('tool.run')).toBe(true)
  expect(m.has('classic.PermissionRequest')).toBe(true)
  await m.get('session.start')!($, { cwd: '/w' }, async () => ({}))
  await m.get('tool.check')!($, { tool: 'Bash', tool_use_id: 'jj1' }, async () => ({ decision: 'ask' }))
  await m.get('classic.PermissionRequest')!($, { tool_name: 'Bash', tool_input: {} }, async () => ({}))
  const verdict = { decision: 'allow', reason: 'safe' }
  const got = await m.get('tool.judge')!($, { tool: 'Bash', tool_use_id: 'jj1' }, async () => verdict)
  expect(got).toBe(verdict)
  await m.get('session.end')!($, { reason: 'exit' }, async () => ({}))
  await new Promise((r) => setTimeout(r, 20))
  const perms = posts.flat().filter((b: any) => b.kind === 'perm')
  expect(perms.map((b: any) => b.phase)).toEqual(['ask', 'settled'])
  expect(perms[1]).toMatchObject({ id: 'jj1', denied: false })
})

test('a permission_prompt notification raises the hand for a checked call, other notifications do nothing', async () => {
  const posts: any[] = []
  const $: any = {
    process: { hookEnv: async () => ({ CLAUDE_PID: '4247', CLAUDE_CODE_SESSION_ID: 's6' }) },
    env: { get: async () => undefined },
    fs: { read: async () => 't' },
    clock: { now: async () => 1, every: () => {} },
    command: { register: async () => {} },
    session: { id: async () => 's6', cwd: async () => '/w', usage: async () => ({}) },
    http: { fetch: async (_u: string, init: any) => (posts.push(JSON.parse(init.body)), { status: 204 }) },
    store: { get: async () => 0, set: async () => {} },
  }
  const m = hooks()
  expect(m.has('classic.Notification')).toBe(true)
  await m.get('session.start')!($, { cwd: '/w' }, async () => ({}))
  const seen: unknown[] = []
  const next = async (x: unknown) => (seen.push(x), {})
  await m.get('classic.Notification')!($, { notification_type: 'idle_prompt', message: 'hello private' }, next)
  await m.get('tool.check')!($, { tool: 'mcp__x__y', tool_use_id: 'nn1' }, async () => ({ decision: 'ask' }))
  await m.get('classic.Notification')!($, { notification_type: 'permission_prompt', message: 'hello private' }, next)
  await m.get('classic.PermissionRequest')!($, { tool_name: 'mcp__x__y', tool_input: {} }, next)
  expect(seen.length).toBe(3)
  await m.get('session.end')!($, { reason: 'exit' }, async () => ({}))
  await new Promise((r) => setTimeout(r, 20))
  const asks = posts.flat().filter((b: any) => b.kind === 'perm' && b.phase === 'ask')
  expect(asks.length).toBe(1)
  expect(asks[0]).toMatchObject({ id: 'nn1', tool: 'mcp__x__y' })
  expect(JSON.stringify(posts)).not.toContain('hello private')
})

function graceWorld(pid: string, sid: string) {
  const posts: any[] = []
  const timers: { ms: number; fn: () => void; cancelled: boolean }[] = []
  const $: any = {
    process: { hookEnv: async () => ({ CLAUDE_PID: pid, CLAUDE_CODE_SESSION_ID: sid }) },
    env: { get: async () => undefined },
    fs: { read: async () => 't' },
    clock: {
      now: async () => 1,
      every: () => {},
      after: (ms: number, fn: () => void) => {
        const t = { ms, fn, cancelled: false }
        timers.push(t)
        return { cancel: () => void (t.cancelled = true) }
      },
    },
    command: { register: async () => {} },
    session: { id: async () => sid, cwd: async () => '/w', usage: async () => ({}) },
    http: { fetch: async (_u: string, init: any) => (posts.push(JSON.parse(init.body)), { status: 204 }) },
    store: { get: async () => 0, set: async () => {} },
  }
  const perms = async (m: Map<string, Function>) => {
    await m.get('session.end')!($, { reason: 'exit' }, async () => ({}))
    await new Promise((r) => setTimeout(r, 20))
    return posts.flat().filter((b: any) => b.kind === 'perm')
  }
  return { $, timers, perms }
}

test('a checked ask that nobody answers is raised after the grace delay, then settled when the tool runs', async () => {
  const { $, timers, perms } = graceWorld('4248', 's7')
  const m = hooks()
  await m.get('session.start')!($, { cwd: '/w' }, async () => ({}))
  await m.get('tool.check')!($, { tool: 'Edit', tool_use_id: 'gr1' }, async () => ({ decision: 'ask' }))
  expect(timers.length).toBe(1)
  expect(timers[0].ms).toBe(1200)
  timers[0].fn()
  await m.get('tool.run')!($, { tool: 'Edit', tool_use_id: 'gr1' }, async () => ({}))
  expect((await perms(m)).map((b: any) => [b.phase, b.id, b.denied])).toEqual([['ask', 'gr1', undefined], ['settled', 'gr1', false]])
})

test('a call that runs before the grace delay raises nothing and its timer is cancelled', async () => {
  const { $, timers, perms } = graceWorld('4249', 's8')
  const m = hooks()
  await m.get('session.start')!($, { cwd: '/w' }, async () => ({}))
  await m.get('tool.check')!($, { tool: 'Edit', tool_use_id: 'gr2' }, async () => ({ decision: 'ask' }))
  await m.get('tool.run')!($, { tool: 'Edit', tool_use_id: 'gr2' }, async () => ({}))
  expect(timers[0].cancelled).toBe(true)
  timers[0].fn()
  expect(await perms(m)).toEqual([])
})

test('a classifier allow before the grace delay raises nothing', async () => {
  const { $, timers, perms } = graceWorld('4250', 's9')
  const m = hooks()
  await m.get('session.start')!($, { cwd: '/w' }, async () => ({}))
  await m.get('tool.check')!($, { tool: 'Bash', tool_use_id: 'gr3' }, async () => ({ decision: 'ask' }))
  await m.get('tool.judge')!($, { tool: 'Bash', tool_use_id: 'gr3' }, async () => ({ decision: 'allow' }))
  expect(timers[0].cancelled).toBe(true)
  timers[0].fn()
  expect(await perms(m)).toEqual([])
})

test('the tool.run matcher leaves out WebFetch and WebSearch only', () => {
  let matcher: any
  const on = ((event: string, ...args: unknown[]) => {
    if (event === 'tool.run') matcher = args[0]
    return { catch: () => {} }
  }) as unknown as Parameters<Register>[0]
  register(on, {} as Parameters<Register>[1])
  const hit = (t: string) => (matcher.tool as RegExp).test(t)
  expect(hit('Bash')).toBe(true)
  expect(hit('mcp__x__y')).toBe(true)
  expect(hit('WebFetch')).toBe(false)
  expect(hit('WebSearch')).toBe(false)
})
