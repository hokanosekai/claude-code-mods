// Requests to the helper over its stdin; the answers are read from its stdout by the supervisor loop and
// handed to rpcOnResult. The token of the live child comes from link.ts.
import type { Child, EngineInterface } from 'claude-code'

import { attach, detach, liveToken } from './link'
import { clean } from './sanitize'
import { isObj } from './shape'

export type RpcError = { code: string; message: string }
export type RpcOutcome = { ok: true; result: unknown } | { ok: false; error: RpcError }

type Waiter = (o: RpcOutcome) => void
const waiters = new Map<string, Waiter>()
let seq = 0

const gone: RpcOutcome = { ok: false, error: { code: 'helper_gone', message: 'le helper ne tourne pas' } }

function failAll(): void {
  const all = [...waiters.values()]
  waiters.clear()
  for (const w of all) w(gone)
}

export function rpcAttach(token: Child | string): void {
  failAll()
  attach(token)
}

// The child ended: every waiting call fails now instead of at its timeout.
export function rpcDetach(token?: Child | string): void {
  if (detach(token)) failAll()
}

export const rpcLiveToken = liveToken

// An answer read from the child's stdout. An id nobody waits for (timed out, forged) is dropped.
export function rpcOnResult(ev: { id: string; result?: unknown; error?: unknown }): void {
  const w = waiters.get(ev.id)
  if (!w) return
  waiters.delete(ev.id)
  if (isObj(ev.error)) w({ ok: false, error: { code: clean(ev.error.code, 40) || 'internal', message: clean(ev.error.message, 300) } })
  else if (ev.result === undefined) w({ ok: false, error: { code: 'bad_response', message: 'réponse du helper sans résultat' } })
  else w({ ok: true, result: ev.result })
}

export async function rpcCall($: EngineInterface, method: string, params: unknown, timeoutMs = 10_000): Promise<RpcOutcome> {
  const token = liveToken()
  if (token === null) return gone
  const id = `r${++seq}`
  const answer = new Promise<RpcOutcome>(resolve => waiters.set(id, resolve))
  const timeout = $.clock
    .sleep(timeoutMs)
    .then<RpcOutcome>(() => ({ ok: false, error: { code: 'timeout', message: `pas de réponse du helper en ${timeoutMs / 1000} s` } }))
  try {
    await $.process.send({ token, text: JSON.stringify({ id, method, params }) + '\n' })
  } catch {
    waiters.delete(id)
    return gone
  }
  const out = await Promise.race([answer, timeout])
  waiters.delete(id)
  return out
}
