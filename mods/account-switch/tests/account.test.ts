import { describe, expect, test } from 'claude-code/testing'

import { validName } from '../hooks/switch'
import { SENTINEL, account, creds, engine, file, start, world } from './harness'

const base = () =>
  world({
    '.credentials.json': creds('live-a'),
    'accounts/.active': 'a',
    'accounts/a.json': creds('old-a'),
    'accounts/b.json': creds('prof-b'),
  })

describe('account-switch', () => {
  test('name validation', () => {
    for (const ok of ['a', 'work-1', 'x'.repeat(32)]) expect(validName(ok)).toBe(true)
    for (const bad of ['', 'A', 'a b', 'a_b', '../x', 'x'.repeat(33), 'é']) expect(validName(bad)).toBe(false)
  })

  test('/account shows active and profile list, no identity line', async ($, on) => {
    const w = base()
    engine(on, w)
    await start($)
    const t = await account($, w)
    expect(t).toContain('active profile: a')
    expect(t).toContain('a *, b')
    expect(t).not.toContain('identity')
  })

  test('status shows the active profile on session.start', async ($, on) => {
    const w = base()
    engine(on, w)
    await start($)
    expect(w.status).toBe('acc a')
  })

  test('no active profile: status stays cleared', async ($, on) => {
    const w = world({ '.credentials.json': creds('live') })
    w.status = 'stale'
    engine(on, w)
    await start($)
    expect(w.status).toBeUndefined()
  })

  test('status follows save and use', async ($, on) => {
    const w = base()
    engine(on, w)
    await start($)
    await account($, w, 'save c')
    expect(w.status).toBe('acc c')
    await account($, w, 'use b')
    expect(w.status).toBe('acc b')
  })

  test('a failing status read never breaks session.start', async ($, on) => {
    const w = base()
    w.failRead = p => p.endsWith('.active')
    engine(on, w)
    await expect(start($)).resolves.toBeDefined()
    expect(w.status).toBeUndefined()
  })

  test('save copies live credentials into a profile and marks it active', async ($, on) => {
    const w = base()
    engine(on, w)
    await start($)
    const t = await account($, w, 'save c')
    expect(t).toContain('saved current login as profile c')
    expect(file(w, 'accounts/c.json')).toBe(creds('live-a'))
    expect(file(w, 'accounts/.active')).toBe('c')
    expect(file(w, 'accounts/c.json.tmp')).toBeUndefined()
  })

  test('use saves the live file back, then swaps and toasts', async ($, on) => {
    const w = base()
    engine(on, w)
    await start($)
    const t = await account($, w, 'use b')
    expect(file(w, 'accounts/a.json')).toBe(creds('live-a')) // rotated token kept
    expect(file(w, '.credentials.json')).toBe(creds('prof-b'))
    expect(file(w, 'accounts/.active')).toBe('b')
    expect(t).toBe('account → b, next request uses it')
    expect(w.seen).toContain('account → b, next request uses it')
  })

  test('rejects bad names and unknown profiles without touching anything', async ($, on) => {
    const w = base()
    engine(on, w)
    await start($)
    expect(await account($, w, 'use ../etc')).toContain('invalid name')
    expect(await account($, w, 'save Bad')).toContain('invalid name')
    expect(await account($, w, 'use nope')).toContain('no profile named nope')
    expect(await account($, w, 'use')).toContain('usage:')
    expect(file(w, '.credentials.json')).toBe(creds('live-a'))
  })

  test('all-or-nothing: a failed save-back leaves .credentials.json untouched', async ($, on) => {
    const w = base()
    w.failWrite = p => p.includes('accounts/a.json')
    engine(on, w)
    await start($)
    const t = await account($, w, 'use b')
    expect(t).toContain('nothing changed')
    expect(file(w, '.credentials.json')).toBe(creds('live-a'))
    expect(file(w, 'accounts/.active')).toBe('a')
    expect(file(w, 'accounts/a.json')).toBe(creds('old-a'))
  })

  test('a lost compare-and-set switches nothing', async ($, on) => {
    const w = base()
    w.racing = true
    engine(on, w)
    await start($)
    expect(await account($, w, 'use b')).toContain('changed meanwhile')
    expect(file(w, '.credentials.json')).toBe(creds('live-a'))
    expect(file(w, 'accounts/.active')).toBe('a')
  })

  test('no content ever leaves the mod, success or failure', async ($, on) => {
    const w = base()
    engine(on, w)
    await start($)
    await account($, w)
    await account($, w, 'save c')
    await account($, w, 'use b')
    w.failCreds = true
    await account($, w, 'use a')
    w.failWrite = () => true
    await account($, w, 'use c')
    await account($, w, 'save d')
    expect(w.seen.length).toBeGreaterThan(5)
    for (const s of w.seen) {
      expect(s).not.toContain(SENTINEL)
      expect(s).not.toContain('secret')
    }
  })
})
