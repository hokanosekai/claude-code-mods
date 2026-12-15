import { describe, expect, test } from 'claude-code/testing'

import { configDir, me, procStartOf, sessionFile, startMatches } from '../hooks/identity'
import { port, world } from './harness'

const file = (o: object) => JSON.stringify(o)
const SF = '/home/u/.claude/sessions/1000.json'
const HOME = { HOME: '/home/u' }

describe('configDir', () => {
  test('CLAUDE_CONFIG_DIR wins', async () => {
    const w = world({ env: { CLAUDE_CONFIG_DIR: '/cfg', ...HOME } })
    expect((await configDir(port(w)))).toBe('/cfg')
  })
  test('falls back to HOME/.claude', async () => {
    const w = world({ env: HOME })
    expect((await configDir(port(w)))).toBe('/home/u/.claude')
  })
})

describe('sessionFile', () => {
  const run = (w: any) => sessionFile(port(w), 1000)
  test('valid JSON gives fields and a uds address', async () => {
    const w = world({ env: HOME, files: new Map([[SF, file({ procStart: '123', sessionId: 'abc', messagingSocketPath: '/run/a.sock', extra: 1 })]]) })
    expect((await run(w))).toEqual({ procStart: '123', sessionId: 'abc', address: 'uds:/run/a.sock' })
  })
  test('missing file is null', async () => {
    const w = world({ env: HOME })
    expect((await run(w))).toBeNull()
  })
  test('invalid JSON is null', async () => {
    const w = world({ env: HOME, files: new Map([[SF, '{nope']]) })
    expect((await run(w))).toBeNull()
  })
  test('a socket path that is not a string gives no address', async () => {
    const w = world({ env: HOME, files: new Map([[SF, file({ procStart: '1', messagingSocketPath: 5 })]]) })
    expect((await run(w))).toEqual({ procStart: '1' })
  })
})

describe('procStartOf', () => {
  const run = (w: any) => procStartOf(port(w), 1000)
  test('from the session file', async () => {
    const w = world({ env: HOME, files: new Map([[SF, file({ procStart: '777' })]]) })
    expect((await run(w))).toBe('file:777')
    expect(w.execs).toEqual([])
  })
  test('file missing, ps answers', async () => {
    const w = world({ env: HOME })
    w.answers.set('ps', { code: 0, stdout: ' Tue Dec 15 00:50:44 2026\n', stderr: '' })
    expect((await run(w))).toBe('ps:Tue Dec 15 00:50:44 2026')
    expect(w.execs).toEqual([['ps', '-o', 'lstart=', '-p', '1000']])
  })
  test('both fail is null', async () => {
    const w = world({ env: HOME })
    w.answers.set('ps', { code: 1, stdout: '', stderr: '' })
    expect((await run(w))).toBeNull()
  })
})

describe('me', () => {
  const run = (w: any) => me(port(w))
  test('hookEnv plus the session file', async () => {
    const w = world({
      sessionId: 'sid', env: HOME, hookEnv: { CLAUDE_PID: '1000' },
      files: new Map([[SF, file({ procStart: '55', messagingSocketPath: '/run/a.sock' })]]),
    })
    expect((await run(w))).toEqual({ pid: 1000, procStart: 'file:55', sessionId: 'sid', address: 'uds:/run/a.sock' })
  })
  test('CLAUDE_PID missing throws', async () => {
    const w = world({ env: HOME })
    w.hookEnv = {}
    expect((await run(w).then(() => '', (e) => String(e.message)))).toContain('crew: no CLAUDE_PID')
  })
  test('no file and ps fails: empty procStart and address', async () => {
    const w = world({ sessionId: 'sid', env: HOME })
    expect((await run(w))).toEqual({ pid: 1000, procStart: '', sessionId: 'sid', address: '' })
  })

  test('reads the session file once', async () => {
    const w = world({ env: HOME, files: new Map([[SF, file({ procStart: '55' })]]) })
    const p = port(w)
    let reads = 0
    const read = p.fs.read
    p.fs.read = async (x: string) => (reads++, read(x))
    await me(p)
    expect(reads).toBe(1)
  })
  test('a ps start is tagged ps:', async () => {
    const w = world({ env: HOME })
    w.answers.set('ps', { code: 0, stdout: 'Tue Dec 15 00:50:44 2026\n', stderr: '' })
    expect((await run(w)).procStart).toBe('ps:Tue Dec 15 00:50:44 2026')
  })
  for (const pid of [' 12 ', '1e2', '0', '-3', '012', '']) test(`CLAUDE_PID ${JSON.stringify(pid)} is rejected`, async () => {
    const w = world({ env: HOME, hookEnv: { CLAUDE_PID: pid } })
    expect(await run(w).then(() => '', (e) => String(e.message))).toContain('crew: no CLAUDE_PID')
  })
})

describe('startMatches', () => {
  const run = (w: any, stored: string) => startMatches(port(w), 1000, stored)
  test('a ps tag compares with ps, even when a session file appeared later', async () => {
    const w = world({ env: HOME, files: new Map([[SF, file({ procStart: '999' })]]) })
    w.answers.set('ps', { code: 0, stdout: 'Tue Dec 15 00:50:44 2026\n', stderr: '' })
    expect(await run(w, 'ps:Tue Dec 15 00:50:44 2026')).toBe(true)
    expect(await run(w, 'ps:other')).toBe(false)
  })
  test('a file tag compares with the file', async () => {
    const w = world({ env: HOME, files: new Map([[SF, file({ procStart: '42' })]]) })
    expect(await run(w, 'file:42')).toBe(true)
    expect(await run(w, 'file:41')).toBe(false)
  })
  test('an untagged value never matches', async () => {
    const w = world({ env: HOME, files: new Map([[SF, file({ procStart: '42' })]]) })
    expect(await run(w, '42')).toBe(false)
  })
})

describe('configDir without HOME', () => {
  test('throws', async () => {
    expect(await configDir(port(world())).then(() => '', (e) => String(e.message))).toContain('crew: no HOME')
  })
})
