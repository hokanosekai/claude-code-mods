import { describe, expect, test } from 'claude-code/testing'

import type { Entry } from '../hooks/registry'
import { cas, listEntries, SKIP } from '../hooks/store'
import { port, world } from './harness'

const set = (w: any, value: unknown) => cas<unknown>(port(w), 'k', () => value)

describe('cas', () => {
  test('writes on an unset key', async () => {
    const w = world()
    expect(await set(w, 1)).toEqual({ ok: true, value: 1 })
    expect(w.store.get('k')?.value).toBe(1)
  })

  test('races once: the second attempt lands after one sleep of 50', async () => {
    const w = world({ racing: 1, now: 1000 })
    expect((await set(w, 1)).ok).toBe(true)
    expect(w.now).toBe(1050)
    expect(w.versions).toBe(1) // an unset key: the miss bumps nothing, the retry's set is version 1
  })

  test('races 5 times: conflict, sleeping 50/100/200/400', async () => {
    const w = world({ racing: 5, now: 0 })
    expect(await set(w, 1)).toEqual({ ok: false, reason: 'conflict' })
    expect(w.now).toBe(750)
    expect(w.racing).toBe(0)
  })

  test('a refused lock answers lock at once', async () => {
    const w = world({ storeLockFails: 1, now: 0 })
    expect(await set(w, 1)).toEqual({ ok: false, reason: 'lock' })
    expect(w.now).toBe(0)
    expect(w.store.has('k')).toBe(false)
  })

  test('an exception from fn propagates, it is not a lock', async () => {
    const w = world()
    await expect(cas(port(w), 'k', () => { throw new Error('boom') })).rejects.toThrow('boom')
  })

  test('SKIP writes nothing', async () => {
    const w = world()
    w.store.set('k', { value: 7, version: 3 })
    w.versions = 3
    expect(await cas(port(w), 'k', () => SKIP)).toEqual({ ok: true, value: 7 })
    expect(w.versions).toBe(3)
  })

  test('undefined on an existing key deletes it', async () => {
    const w = world()
    w.store.set('k', { value: 7, version: 1 })
    w.versions = 1
    expect(await cas(port(w), 'k', () => undefined)).toEqual({ ok: true, value: undefined })
    expect(w.store.has('k')).toBe(false)
  })

  test('undefined on an unset key makes no call', async () => {
    const w = world({ storeLockFails: 1 }) // a write attempt would reject and show as lock
    expect(await cas(port(w), 'k', () => undefined)).toEqual({ ok: true, value: undefined })
    expect(w.versions).toBe(0)
    expect(w.storeLockFails).toBe(1)
  })
})

const base = { kind: 'durable', spawnedBy: 'user', cwd: '/x', group: 'g', backend: 'tmux', brief: 'b', trustWait: false } as const
const owner = (pid: number, procStart: string) => ({ pid, procStart, sessionId: `s${pid}`, address: '' })
const NOW = 1_000_000
const expiredC = { ...base, scope: 'c', state: 'pending', pendingSince: NOW - 100_000 }

describe('listEntries', () => {
  test('purges expired and dead, keeps live, fresh and odd keys', async () => {
    const w = world({
      env: { HOME: '/home/u' },
      files: new Map([['/home/u/.claude/sessions/11.json', JSON.stringify({ procStart: '100' })]]),
    })
    const put = (k: string, v: unknown) => w.store.set(k, { value: v, version: ++w.versions })
    put('crew/s/b', { ...base, scope: 'b', state: 'live', owner: owner(22, 'file:200'), pendingSince: NOW - 9000 })
    put('crew/s/a', { ...base, scope: 'a', state: 'live', owner: owner(11, 'file:100'), pendingSince: NOW - 9000 })
    put('crew/s/c', expiredC)
    put('crew/s/d', { ...base, scope: 'd', state: 'pending', pendingSince: NOW - 1000 })
    put('crew/s/e', { ...base, scope: 'e', state: 'pending', trustWait: true, pendingSince: NOW - 200_000 })
    put('other/x', { stays: true })
    put('crew/s/z', 'not an object')
    w.answers.set('ps', { code: 0, stdout: '  11\n', stderr: '' }) // only pid 11 exists
    const got: Entry[] = await listEntries(port(w), NOW)
    expect(got.map((e) => e.scope)).toEqual(['a', 'd', 'e'])
    expect([...w.store.keys()].sort()).toEqual(['crew/s/a', 'crew/s/d', 'crew/s/e', 'crew/s/z', 'other/x'])
  })

  test('a purge that races once still lands on the retry', async () => {
    const w = world({ racing: 1 }) // the first versioned delete misses
    w.store.set('crew/s/c', { value: expiredC, version: 1 })
    w.versions = 1
    expect(await listEntries(port(w), NOW)).toEqual([])
    expect(w.store.has('crew/s/c')).toBe(false)
  })

  test('skips the purge when the entry changed between read and delete', async () => {
    const w = world()
    w.store.set('crew/s/c', { value: expiredC, version: 1 })
    w.versions = 1
    // another session re-reserves the scope after our read: fresh pending, new version
    w.beforeWrite = (op, key) => {
      if (op === 'delete') w.store.set(key, { value: { ...expiredC, pendingSince: NOW }, version: ++w.versions })
      w.beforeWrite = undefined
    }
    expect((await listEntries(port(w), NOW)).length).toBe(0) // the stale read is not returned
    expect((w.store.get('crew/s/c')?.value as Entry).pendingSince).toBe(NOW) // the new reservation survives
  })

  const sessions = (...pids: [number, string][]) =>
    new Map(pids.map(([p, ps]) => [`/home/u/.claude/sessions/${p}.json`, JSON.stringify({ procStart: ps })] as [string, string]))
  const live = (scope: string, o: unknown) => ({ ...base, scope, state: 'live', owner: o, pendingSince: NOW - 9000 })
  const put = (w: any, k: string, v: unknown) => w.store.set(k, { value: v, version: ++w.versions })

  test('an entry written with a ps tag stays alive after the session file appears', async () => {
    const w = world({ env: { HOME: '/home/u' }, files: sessions([11, '5555']) })
    put(w, 'crew/s/a', live('a', owner(11, 'ps:Tue Dec 15 00:50:44 2026')))
    w.answers.set('ps', (argv) => argv.includes('lstart=')
      ? { code: 0, stdout: 'Tue Dec 15 00:50:44 2026\n', stderr: '' }
      : { code: 0, stdout: '11\n', stderr: '' })
    expect((await listEntries(port(w), NOW)).map((e) => e.scope)).toEqual(['a'])
    expect(w.store.has('crew/s/a')).toBe(true)
  })

  test('a stale session file with the pid absent from the batch ps is purged', async () => {
    const w = world({ env: { HOME: '/home/u' }, files: sessions([11, '100'], [12, '100']) })
    put(w, 'crew/s/a', live('a', owner(11, 'file:100')))
    put(w, 'crew/s/b', live('b', owner(12, 'file:100')))
    w.answers.set('ps', { code: 0, stdout: '11\n', stderr: '' })
    expect((await listEntries(port(w), NOW)).map((e) => e.scope)).toEqual(['a'])
    expect(w.store.has('crew/s/b')).toBe(false)
    expect(w.execs.filter((a) => a[0] === 'ps')).toEqual([['ps', '-o', 'pid=', '-p', '11,12']]) // one batch
  })

  test('ps exiting 1 with no output means nobody is alive', async () => {
    const w = world({ env: { HOME: '/home/u' }, files: sessions([11, '100']) })
    put(w, 'crew/s/a', live('a', owner(11, 'file:100')))
    w.answers.set('ps', { code: 1, stdout: '', stderr: '' })
    expect(await listEntries(port(w), NOW)).toEqual([])
    expect(w.logs).toEqual([])
  })

  test('ps failing falls back to session files and logs once', async () => {
    const w = world({ env: { HOME: '/home/u' }, files: sessions([11, '100']) })
    put(w, 'crew/s/a', live('a', owner(11, 'file:100')))
    put(w, 'crew/s/b', live('b', owner(12, 'file:100'))) // no file: dead
    put(w, 'crew/s/c', live('c', owner(13, 'file:100'))) // no file: dead
    // no answer for ps: exit 127
    expect((await listEntries(port(w), NOW)).map((e) => e.scope)).toEqual(['a'])
    expect(w.logs).toEqual(['crew: ps unavailable, liveness from session files only'])
  })

  test('a live entry without a usable owner is purged', async () => {
    const w = world({ env: { HOME: '/home/u' } })
    put(w, 'crew/s/a', live('a', undefined))
    put(w, 'crew/s/b', live('b', { pid: '12', procStart: 'file:1', sessionId: 's', address: '' }))
    put(w, 'crew/s/c', live('c', { pid: 0, procStart: 'file:1', sessionId: 's', address: '' }))
    put(w, 'crew/s/d', live('d', { pid: 5, procStart: 7, sessionId: 's', address: '' }))
    expect(await listEntries(port(w), NOW)).toEqual([])
    expect([...w.store.keys()]).toEqual([])
  })
})

describe('stale pair sweep', () => {
  test('listEntries drops pair keys with no message in the last hour and keeps recent ones', async () => {
    const w = world()
    const set = (k: string, stamps: number[]) => w.store.set(k, { value: { stamps, notified: true }, version: ++w.versions })
    set('crew/pair/a:b', [0, 1])
    set('crew/pair/c:d', [3_600_000 + 5_000])
    await listEntries(port(w), 3_600_000 + 10_000)
    expect([...w.store.keys()]).toEqual(['crew/pair/c:d'])
  })
})
