// openspaced's routes: ingest from the mods, pairing, state, SSE and the page.
import { realpathSync, statSync } from 'node:fs'
import { join, normalize, sep } from 'node:path'

import { parseEvent, type Patch } from '../shared/wire'
import { cookieToken, hostOk, MAX_BODY, MAX_EVENTS, SECURITY_HEADERS } from './guard'
import { floorInfos, floorsOf } from './floors'
import { emptyState, noEffects, patches, reduce, view, type State } from './reduce'
import { Hub } from './sse'
import { isAlive, sweep, type Alive } from './sweep'
import { sameToken } from './token'
import { weatherOf } from './weather'

export type Options = { port: number; token: string; publicDir: string; now?: () => number; alive?: Alive; sweepMs?: number; pingMs?: number }

const HELP = '<!doctype html><meta charset="utf-8"><title>openspace</title><p>Run <code>openspaced pair</code> in a terminal and open the link it prints.</p>'

export function startServer(o: Options) {
  const now = o.now ?? Date.now
  const state: State = emptyState()
  const hub = new Hub()
  const meta = () => ({ floors: floorInfos(floorsOf(state.sessions.values(), new Map(state.floorBorn)), state.sessions.values()), weather: weatherOf(state.sessions.values(), now()) })
  let lastMeta = JSON.stringify(meta())
  const root = normalize(o.publicDir)
  const headers = (extra: Record<string, string> = {}) => ({ ...SECURITY_HEADERS, ...extra })
  const text = (status: number, body = '') => new Response(body, { status, headers: headers({ 'Content-Type': 'text/plain; charset=utf-8' }) })
  const publish = (ps: Patch[]) => {
    for (const p of ps) hub.send('patch', p)
    // floors and weather change with sessions, with the clock (an old reading, a passed reset): sent only when they differ
    const m = meta()
    const text = JSON.stringify(m)
    if (text === lastMeta) return
    lastMeta = text
    hub.send('patch', { kind: 'meta', ...m } satisfies Patch)
  }

  let lastSweep = now()
  const sweeper = setInterval(() => {
    const t = now()
    const fx = sweep(state, t, lastSweep, o.alive ?? isAlive)
    lastSweep = t
    publish(patches(state, fx))
  }, o.sweepMs ?? 5000)
  const pinger = setInterval(() => hub.send('ping', {}), o.pingMs ?? 20_000)

  async function readBody(req: Request): Promise<string | null> {
    if (!req.body) return ''
    const reader = req.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > MAX_BODY) {
        await reader.cancel().catch(() => {})
        return null
      }
      chunks.push(value)
    }
    const all = new Uint8Array(total)
    let off = 0
    for (const c of chunks) {
      all.set(c, off)
      off += c.byteLength
    }
    return new TextDecoder().decode(all)
  }

  async function ingest(req: Request): Promise<Response> {
    if (req.method !== 'POST') return text(405)
    if (!sameToken(req.headers.get('x-openspace-token'), o.token)) return text(401)
    if (req.headers.get('content-type') !== 'application/json') return text(415)
    if (req.headers.get('origin') !== null) return text(403)
    if (Number(req.headers.get('content-length') ?? '0') > MAX_BODY) return text(413)
    const raw = await readBody(req)
    if (raw === null) return text(413)
    let list: unknown
    try {
      list = JSON.parse(raw)
    } catch {
      return text(400)
    }
    if (!Array.isArray(list) || list.length > MAX_EVENTS) return text(400)
    const fx = noEffects()
    const t = now()
    for (const x of list) {
      const e = parseEvent(x)
      if (e) reduce(state, e, t, fx)
    }
    publish(patches(state, fx))
    return new Response(null, { status: 204, headers: headers() })
  }

  async function serveStatic(path: string): Promise<Response> {
    let rel: string
    try {
      rel = decodeURIComponent(path === '/' ? 'index.html' : path.replace(/^\/+/, ''))
    } catch {
      return text(404)
    }
    try {
      const realRoot = realpathSync(root)
      const real = realpathSync(normalize(join(realRoot, rel)))
      if (!real.startsWith(realRoot + sep) || !statSync(real).isFile()) return text(404)
      return new Response(Bun.file(real), { headers: headers() })
    } catch {
      return text(404)
    }
  }

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: o.port,
    idleTimeout: 0,
    async fetch(req) {
      if (!hostOk(req, server.port)) return text(421, 'misdirected request')
      const url = new URL(req.url)
      if (url.pathname === '/ingest') return ingest(req)
      if (req.method !== 'GET') return text(405)
      if (url.pathname === '/pair') {
        if (!sameToken(url.searchParams.get('t'), o.token)) return text(401, 'bad pairing link')
        return new Response(null, { status: 303, headers: headers({ Location: '/', 'Set-Cookie': `openspace=${o.token}; HttpOnly; SameSite=Strict; Path=/` }) })
      }
      if (!sameToken(cookieToken(req), o.token)) {
        return url.pathname === '/' ? new Response(HELP, { status: 401, headers: headers({ 'Content-Type': 'text/html; charset=utf-8' }) }) : text(401)
      }
      if (url.pathname === '/state') return Response.json({ sessions: [...state.sessions.values()].map(view), ...meta() }, { headers: headers() })
      if (url.pathname === '/events') return new Response(hub.stream(req.signal), { headers: headers({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' }) })
      return serveStatic(url.pathname)
    },
  })

  return {
    server,
    state,
    hub,
    stop: () => {
      clearInterval(sweeper)
      clearInterval(pinger)
      server.stop(true)
    },
  }
}
