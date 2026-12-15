import { describe, expect, test } from 'claude-code/testing'

import { close, type Caller } from '../hooks/close'
import { KEY, type Entry, type Owner } from '../hooks/registry'
import { port, world } from './harness'

const SF = '/home/u/.claude/sessions/500.json'
const owner: Owner = { pid: 500, procStart: 'file:111', sessionId: 's', address: 'uds:/run/500.sock' }
const live = (over: Partial<Entry> = {}): Entry => ({
  scope: 'alpha', kind: 'durable', state: 'live', owner, spawnedBy: 'user', cwd: '/w', group: 'g', backend: 'kitty', brief: '', trustWait: false, pendingSince: 1, startedAt: 2, ...over,
})
const sess = (procStart: string) => JSON.stringify({ procStart })
const put = (w: any, e: Entry) => w.store.set(KEY.entry(e.scope), { value: e, version: ++w.versions })
const setup = (e: Entry | undefined, procStart = '111') => {
  const w = world({ env: { HOME: '/home/u' }, files: new Map([[SF, sess(procStart)]]) })
  w.answers.set('ps', (a) => ({ code: 0, stdout: a[2] === 'args=' ? '/usr/bin/claude -n alpha\n' : '500\n', stderr: '' }))
  w.answers.set('kill', { code: 0, stdout: '', stderr: '' })
  if (e) put(w, e)
  return w
}
const other: Owner = { pid: 9, procStart: 'file:1', sessionId: 'o', address: '' }
const session = (isLead: boolean, scope?: string): Caller => ({ kind: 'session', owner: other, isLead, scope })
const user: Caller = { kind: 'user' }
const go = (w: any, c: Caller, now = 10) => close(port(w), 'alpha', c, { now })
const kills = (w: any) => w.execs.filter((a: string[]) => a[0] === 'kill')
const stored = (w: any) => w.store.get(KEY.entry('alpha'))?.value as Entry | undefined

describe('close', () => {
  test('missing entry', async () => {
    expect(await go(setup(undefined), user)).toEqual({ ok: false, message: 'alpha is not running' })
  })

  describe('rights', () => {
    test('a non-lead session on a durable scope is refused', async () => {
      const w = setup(live())
      expect((await go(w, session(false, 'beta'))).ok).toBe(false)
      expect(w.sent).toEqual([])
    })
    test('the spawner of an ephemeral may close it', async () => {
      const w = setup(live({ kind: 'ephemeral', spawnedBy: 'beta', spawner: { pid: 9, procStart: 'file:1' } }))
      expect((await go(w, session(false, 'beta'))).ok).toBe(true)
      expect(w.sent.length).toBe(1)
    })
    test('a caller with no entry of its own is refused even as the spawner', async () => {
      const w = setup(live({ kind: 'ephemeral', spawnedBy: 'beta', spawner: { pid: 9, procStart: 'file:1' } }))
      expect((await go(w, session(false))).ok).toBe(false)
    })
    test('another session on an ephemeral is refused', async () => {
      const w = setup(live({ kind: 'ephemeral', spawnedBy: 'beta', spawner: { pid: 8, procStart: 'file:1' } }))
      expect((await go(w, session(false, 'beta'))).ok).toBe(false)
    })
    test('the lead may close a durable scope', async () => {
      expect((await go(setup(live()), session(true))).ok).toBe(true)
    })
  })

  test('pending entry is deleted', async () => {
    const w = setup({ ...live(), state: 'pending', owner: undefined })
    const r = await go(w, user)
    expect(r.ok).toBe(true)
    expect(r.message).toContain('starting')
    expect(stored(w)).toBeUndefined()
  })

  test('phase 1: message sent, closeRequestedAt written, no wait, no kill', async () => {
    const w = setup(live())
    const r = await go(w, user, 5000)
    expect(r).toEqual({ ok: true, message: 'close requested for alpha; run it again after 30 s to force' })
    expect(w.sent).toEqual([{ to: 'uds:/run/500.sock', text: '[crew] close requested by user: please finish your current step and exit with /exit.' }])
    expect(stored(w)!.closeRequestedAt).toBe(5000)
    expect(w.now).toBe(0)
    expect(kills(w)).toEqual([])
  })

  test('phase 1 names the requesting session', async () => {
    const w = setup(live())
    await go(w, session(true, 'lead'))
    expect(w.sent[0]!.text).toContain('requested by lead:')
  })

  test('empty address: nothing sent, still recorded', async () => {
    const w = setup(live({ owner: { ...owner, address: '' } }))
    expect((await go(w, user)).ok).toBe(true)
    expect(w.sent).toEqual([])
    expect(stored(w)!.closeRequestedAt).toBe(10)
  })

  test('too soon: reports the age, no kill, no second message', async () => {
    const w = setup(live({ closeRequestedAt: 1000 }))
    const r = await go(w, user, 13_500)
    expect(r).toEqual({ ok: false, message: 'close already requested 12 s ago' })
    expect(kills(w)).toEqual([])
    expect(w.sent).toEqual([])
  })

  test('phase 2 after 30 s, start matches: kill -TERM', async () => {
    const w = setup(live({ closeRequestedAt: 1000 }))
    expect((await go(w, user, 31_000)).ok).toBe(true)
    expect(kills(w)).toEqual([['kill', '-TERM', '500']])
  })

  test('phase 2, a ps-tagged owner that matches: kill -TERM', async () => {
    const w = setup(live({ owner: { ...owner, procStart: 'ps:Tue' }, closeRequestedAt: 1000 }))
    w.answers.set('ps', (a) => ({ code: 0, stdout: a[2] === 'lstart=' ? 'Tue\n' : a[2] === 'args=' ? 'claude\n' : '500\n', stderr: '' }))
    expect((await go(w, user, 31_000)).ok).toBe(true)
    expect(kills(w)).toEqual([['kill', '-TERM', '500']])
  })

  test('phase 2, the process is not claude: no kill', async () => {
    const w = setup(live({ closeRequestedAt: 1000 }))
    w.answers.set('ps', (a) => ({ code: 0, stdout: a[2] === 'args=' ? '/usr/bin/vim notes.md\n' : '500\n', stderr: '' }))
    expect(await go(w, user, 31_000)).toEqual({ ok: false, message: 'process 500 is not claude, not killing' })
    expect(kills(w)).toEqual([])
  })

  test('phase 2, node or bun running claude, or the configured command, is accepted', async () => {
    for (const [args, command] of [['node /x/claude/cli.js', undefined], ['bun /x/claude-code/cli.js', undefined], ['/opt/cc/mycc --flag', '/opt/cc/mycc']] as const) {
      const w = setup(live({ closeRequestedAt: 1000 }))
      w.answers.set('ps', (a) => ({ code: 0, stdout: a[2] === 'args=' ? `${args}\n` : '500\n', stderr: '' }))
      expect((await close(port(w), 'alpha', user, { now: 31_000, command })).ok, args).toBe(true)
      expect(kills(w)).toEqual([['kill', '-TERM', '500']])
    }
    const w = setup(live({ closeRequestedAt: 1000 }))
    w.answers.set('ps', (a) => ({ code: 0, stdout: a[2] === 'args=' ? 'node /x/server.js\n' : '500\n', stderr: '' }))
    expect((await go(w, user, 31_000)).ok).toBe(false)
  })

  test('phase 1, a send that throws is logged and closeRequestedAt is still written', async () => {
    const w = setup(live())
    const $ = port(w)
    $.session.send = async () => {
      throw new Error('socket gone')
    }
    expect((await close($, 'alpha', user, { now: 10 })).ok).toBe(true)
    expect(stored(w)?.closeRequestedAt).toBe(10)
    expect(w.logs.join('\n')).toContain('socket gone')
  })

  test('phase 2, empty procStart: never kill', async () => {
    const w = setup(live({ owner: { ...owner, procStart: '' }, closeRequestedAt: 1000 }))
    expect(await go(w, user, 31_000)).toEqual({ ok: false, message: 'cannot verify the process, not killing alpha' })
    expect(kills(w)).toEqual([])
  })

  test('phase 2, process changed between the lookup and the kill: pid reused, no kill', async () => {
    const w = setup(live({ closeRequestedAt: 1000 }))
    let reads = 0
    // listEntries reads the session file twice (lookup, re-read), the third read is the check before the kill
    class Flip extends Map<string, string> {
      override get(k: string) {
        return k === SF && ++reads >= 3 ? sess('222') : sess('111')
      }
    }
    w.files = new Flip([[SF, sess('111')]])
    expect(await go(w, user, 31_000)).toEqual({ ok: false, message: 'alpha: pid reused, not killing' })
    expect(kills(w)).toEqual([])
  })

  test('phase 2, entry gone by then: closed, no kill', async () => {
    const w = setup(live({ closeRequestedAt: 1000 }))
    w.answers.set('ps', { code: 1, stdout: '', stderr: '' })
    expect((await go(w, user, 31_000)).ok).toBe(false) // purged at the first lookup: not running
    expect(kills(w)).toEqual([])
  })

  test('pid 0 and -1 are never killed', async () => {
    for (const pid of [0, -1, 1]) {
      const w = setup(live({ owner: { ...owner, pid }, closeRequestedAt: 1000 }))
      await go(w, user, 31_000)
      expect(kills(w)).toEqual([])
    }
  })
})
