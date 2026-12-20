import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { startServer } from './server'

const TOKEN = 'a'.repeat(64)
let srv: ReturnType<typeof startServer>
let base = ''
let seq = 0

beforeEach(() => {
  const pub = mkdtempSync(join(tmpdir(), 'os-pub-'))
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
