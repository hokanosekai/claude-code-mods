import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { startServer } from './server'

const TOKEN = 'a'.repeat(64)
let srv: ReturnType<typeof startServer>
let base = ''
let seq = 0
let pubDir = ''

beforeEach(() => {
  const pub = mkdtempSync(join(tmpdir(), 'os-pub-'))
  pubDir = pub
  writeFileSync(join(pub, 'index.html'), '<p>room</p>')
  srv = startServer({ port: 0, token: TOKEN, publicDir: pub, alive: () => true, sweepMs: 60_000, pingMs: 60_000 })
  base = `http://127.0.0.1:${srv.server.port}`
})
afterEach(() => srv.stop())

const ev = (o: object) => ({ pid: 42, sid: 's', epoch: 1, seq: seq++, ...o })
const post = (body: unknown, h: Record<string, string> = {}) =>
  fetch(`${base}/ingest`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Openspace-Token': TOKEN, ...h }, body: JSON.stringify(body) })
const cookie = { Cookie: `openspace=${TOKEN}` }

async function readUntil(reader: ReadableStreamDefaultReader<Uint8Array>, needle: string, ms = 2000): Promise<string> {
  const dec = new TextDecoder()
  let acc = ''
  const end = Date.now() + ms
  while (Date.now() < end && !acc.includes(needle)) {
    const r = (await Promise.race([reader.read(), Bun.sleep(end - Date.now()).then(() => ({ done: true, value: undefined }))])) as ReadableStreamReadResult<Uint8Array>
    if (r.done) break
    acc += dec.decode(r.value)
  }
  return acc
}

describe('ingest', () => {
  test('events land in the state', async () => {
    expect((await post([ev({ kind: 'session', cwdName: 'infra' })])).status).toBe(204)
    const j: any = await (await fetch(`${base}/state`, { headers: cookie })).json()
    expect(j.sessions[0].displayName).toBe('infra')
  })
  test('the new bodies land in the state: repo, agent task, idle time', async () => {
    await post([
      ev({ kind: 'session', cwdName: 'app', repo: 'mono' }),
      ev({ kind: 'agent', phase: 'start', agentId: 'a1', type: 'Explore', desc: 'find' }),
      ev({ kind: 'agent', phase: 'task', agentId: 'a1', text: 'reading the router' }),
    ])
    const j: any = await (await fetch(`${base}/state`, { headers: cookie })).json()
    expect(j.sessions[0]).toMatchObject({ repo: 'mono', sid: 's', seat: 0, agents: [{ id: 'a1', task: 'reading the router' }] })
    expect(typeof j.sessions[0].idleSince).toBe('number')
  })
  test('401 without the token', async () => expect((await post([], { 'X-Openspace-Token': 'b'.repeat(64) })).status).toBe(401))
  test('415 when not application/json', async () => expect((await post([], { 'Content-Type': 'text/plain' })).status).toBe(415))
  test('403 when an Origin is sent', async () => expect((await post([], { Origin: 'https://evil.example' })).status).toBe(403))
  test('413 past 256 KiB', async () => expect((await post(['x'.repeat(300 * 1024)])).status).toBe(413))
  test('malformed events are skipped, the rest applied', async () => {
    expect((await post([{ nope: 1 }, ev({ kind: 'session', cwdName: 'ok' })])).status).toBe(204)
    const j: any = await (await fetch(`${base}/state`, { headers: cookie })).json()
    expect(j.sessions.length).toBe(1)
  })
})

describe('page routes', () => {
  test('state and page need the cookie', async () => {
    expect((await fetch(`${base}/state`)).status).toBe(401)
    expect((await fetch(`${base}/`)).status).toBe(401)
  })
  test('pair sets an HttpOnly SameSite=Strict cookie and redirects', async () => {
    const r = await fetch(`${base}/pair?t=${TOKEN}`, { redirect: 'manual' })
    expect(r.status).toBe(303)
    expect(r.headers.get('set-cookie')).toContain('HttpOnly')
    expect(r.headers.get('set-cookie')).toContain('SameSite=Strict')
    expect((await fetch(`${base}/pair?t=nope`, { redirect: 'manual' })).status).toBe(401)
  })
  test('the page is served with a CSP', async () => {
    const r = await fetch(`${base}/`, { headers: cookie })
    expect(await r.text()).toBe('<p>room</p>')
    expect(r.headers.get('content-security-policy')).toContain("default-src 'self'")
    expect(r.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
    expect(r.headers.get('content-security-policy')).toContain("base-uri 'none'")
  })
  test('a path outside the public folder is 404', async () => expect((await fetch(`${base}/..%2f..%2fetc%2fpasswd`, { headers: cookie })).status).toBe(404))
  test('SSE sends a patch after an ingest', async () => {
    const r = await fetch(`${base}/events`, { headers: cookie })
    const reader = r.body!.getReader()
    await readUntil(reader, ': open')
    await post([ev({ kind: 'session', cwdName: 'live' })])
    const text = await readUntil(reader, 'live')
    expect(text).toContain('event: patch')
    expect(text).toContain('"displayName":"live"')
    await reader.cancel()
  })

})

describe('hardening', () => {
  test('chunked body over the limit is 413', async () => {
    const chunk = new TextEncoder().encode('x'.repeat(64 * 1024))
    const body = new ReadableStream({
      pull(c) {
        c.enqueue(chunk)
      },
    })
    const r = await fetch(`${base}/ingest`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Openspace-Token': TOKEN }, body, duplex: 'half' } as RequestInit)
    expect(r.status).toBe(413)
  })
  test('multi-byte body under 256 Ki chars but over 256 KiB is 413', async () => {
    expect((await post(['€'.repeat(100_000)])).status).toBe(413)
  })
  test('chunked multi-byte body over 256 KiB is 413', async () => {
    const chunk = new TextEncoder().encode('€'.repeat(10_000))
    const body = new ReadableStream({
      pull(c) {
        c.enqueue(chunk)
      },
    })
    const r = await fetch(`${base}/ingest`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Openspace-Token': TOKEN }, body, duplex: 'half' } as RequestInit)
    expect(r.status).toBe(413)
  })
  test('non-ASCII token header is 401 (raw socket)', async () => {
    const raw = await new Promise<number>((res) => {
      const s = Bun.connect({ hostname: '127.0.0.1', port: srv.server.port!, socket: { data(sock, d) { res(Number(new TextDecoder().decode(d).split(' ')[1])); sock.end() }, open(sock) { sock.write(Buffer.from(`POST /ingest HTTP/1.1\r\nHost: 127.0.0.1:${srv.server.port}\r\nContent-Type: application/json\r\nContent-Length: 2\r\nX-Openspace-Token: ${'é'.repeat(64)}\r\n\r\n[]`, 'latin1')) } } })
      void s
    })
    expect(raw).toBe(401)
  })
  test('a symlink pointing outside the public dir is 404', async () => {
    const out = mkdtempSync(join(tmpdir(), 'os-out-'))
    writeFileSync(join(out, 'secret.txt'), 'nope')
    symlinkSync(join(out, 'secret.txt'), join(pubDir, 'link.txt'))
    expect((await fetch(`${base}/link.txt`, { headers: cookie })).status).toBe(404)
    expect((await fetch(`${base}/%00`, { headers: cookie })).status).toBe(404)
  })
  test('a closed SSE client leaves the hub', async () => {
    const ac = new AbortController()
    const r = await fetch(`${base}/events`, { headers: cookie, signal: ac.signal })
    const reader = r.body!.getReader()
    await readUntil(reader, ': open')
    expect(srv.hub.size).toBe(1)
    ac.abort()
    const end = Date.now() + 2000
    while (srv.hub.size > 0 && Date.now() < end) await Bun.sleep(25)
    expect(srv.hub.size).toBe(0)
  })
})

describe('floors and weather', () => {
  const hb = (over: object) => ev({ kind: 'hb', agents: [], turnActive: false, pendingPerms: [], ctxTokens: 0, ctxWindow: 0, cost: 0, cwdName: 'a', model: 'm', ...over })
  test('/state carries the floors and the weather', async () => {
    await post([ev({ kind: 'session', cwdName: 'a', repo: 'mono' }), ev({ pid: 43, kind: 'session', cwdName: 'b', repo: 'mono' }), hb({ limits: [{ kind: 'five_hour', pct: 62 }] })])
    const j: any = await (await fetch(`${base}/state`, { headers: cookie })).json()
    expect(j.floors).toEqual([{ n: 0, repo: null, count: 0 }, { n: 1, repo: 'mono', count: 2 }])
    expect(j.weather).toEqual({ kind: 'five_hour', pct: 62 })
    expect(j.sessions.every((x: any) => x.floor === 1)).toBe(true)
  })
  test('a meta patch follows when the floors change', async () => {
    const res = await fetch(`${base}/events`, { headers: cookie })
    const reader = res.body!.getReader()
    await post([ev({ kind: 'session', cwdName: 'a', repo: 'mono' })])
    await post([ev({ pid: 43, kind: 'session', cwdName: 'b', repo: 'mono' })])
    const got = await readUntil(reader, '"count":2')
    const metas = got.split('\n').filter((l) => l.includes('"kind":"meta"'))
    expect(metas.some((l) => l.includes('"floors":[{"n":0,"repo":null,"count":0},{"n":1,"repo":"mono","count":2}]'))).toBe(true)
    await reader.cancel()
  })
  test('no meta patch when nothing about floors or weather changed', async () => {
    await post([ev({ kind: 'session', cwdName: 'a', repo: 'mono' })])
    const res = await fetch(`${base}/events`, { headers: cookie })
    const reader = res.body!.getReader()
    await post([ev({ kind: 'turn', phase: 'start' })])
    // positive control: a second session on the repo must produce the one meta patch, the turn before it none
    await post([ev({ pid: 43, kind: 'session', cwdName: 'b', repo: 'mono' })])
    const got = await readUntil(reader, '"count":2')
    expect(got).toContain('"count":2')
    expect(got.split('"kind":"meta"').length - 1).toBe(1)
    await reader.cancel()
  })
})
