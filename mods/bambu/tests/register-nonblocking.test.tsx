import type { Register } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import { register } from '../hooks/register'

// A fake engine whose tool.register and command.register never settle (an agent filtered the tools out, so the
// engine keeps waiting) or reject; every other $ call answers undefined.
function fake$(mode: 'hang' | 'reject') {
  const started: string[] = []
  const logs: string[] = []
  const settle = (name: string) => {
    started.push(name)
    return mode === 'hang' ? new Promise<void>(() => {}) : Promise.reject(new Error('boom'))
  }
  const leaf = (): any => new Proxy(() => Promise.resolve(undefined), { get: (_t, k) => (k === 'then' ? undefined : leaf()) })
  const $: any = new Proxy({
    tool: { register: (t: { name: string }) => settle(t.name) },
    command: { register: (c: { name: string }) => settle('command ' + c.name) },
    ui: { log: (t: string) => { logs.push(String(t)); }, status: () => {} },
  } as any, { get: (t, k) => (k in t ? t[k] : leaf()) })
  return { $, started, logs }
}

function startHook(): Function {
  const hooks = new Map<string, Function>()
  const on = ((event: string, ...args: unknown[]) => {
    const cb = args.at(-1)
    if (typeof cb === 'function' && !hooks.has(event)) hooks.set(event, cb)
    return { catch: () => {} }
  }) as unknown as Parameters<Register>[0]
  register(on, {} as Parameters<Register>[1])
  return hooks.get('session.start')!
}

const settled = (p: Promise<unknown>) =>
  Promise.race([p.then(() => 'done'), new Promise((r) => setTimeout(() => r('blocked'), 300))])

test('session.start does not wait for registrations that never settle', async () => {
  const start = startHook()
  const { $, started } = fake$('hang')
  expect(await settled(start($, { isInteractive: true, cwd: '/work' }, async () => ({})))).toBe('done')
  expect(started).toContain('bambu_status')
  expect(started).toContain('command bambu')
  expect(started.length).toBeGreaterThanOrEqual(16)
})

test('a rejected registration is logged, not thrown', async () => {
  const start = startHook()
  const { $, logs } = fake$('reject')
  expect(await settled(start($, { isInteractive: true, cwd: '/work' }, async () => ({})))).toBe('done')
  await new Promise((r) => setTimeout(r, 20))
  expect(logs.some((l) => l.includes('not registered') && l.includes('boom'))).toBe(true)
})
