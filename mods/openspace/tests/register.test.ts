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
